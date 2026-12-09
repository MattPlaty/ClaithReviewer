BEGIN;

CREATE TABLE public.assessment_task_runs (
    task_id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    lease_token uuid UNIQUE,
    expires_at timestamptz(6),
    project_record_version integer,
    CONSTRAINT assessment_run_task_fk FOREIGN KEY (consultant_id, project_id, task_id)
        REFERENCES public.agent_tasks (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ((lease_token IS NULL) = (expires_at IS NULL)),
    CHECK ((lease_token IS NULL) = (project_record_version IS NULL))
);

-- The task references permit a trusted bootstrap before the worker has a
-- project scope. No application or worker role can query this table directly.
ALTER TABLE public.assessment_task_runs ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.cliath_register_assessment_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    brief jsonb;
    mode text;
BEGIN
    IF NEW.task_type <> 'evidence_review' OR NOT (NEW.input ? 'assessment') THEN
        RETURN NEW;
    END IF;

    brief := NEW.input -> 'assessment';
    mode := brief ->> 'mode';
    IF NOT public.cliath_can_read_project(NEW.consultant_id, NEW.project_id)
        OR NOT COALESCE(mode IN ('baseline', 'targeted', 'discovery'), false)
        OR jsonb_typeof(brief -> 'standards') IS DISTINCT FROM 'array'
        OR NOT COALESCE(length(btrim(brief ->> 'title')) BETWEEN 1 AND 200, false)
        OR NOT COALESCE(length(btrim(brief ->> 'scope')) BETWEEN 1 AND 8000, false)
        OR NOT COALESCE(brief ->> 'audience' IN ('internal', 'client-facing', 'unknown'), false) THEN
        RAISE EXCEPTION 'invalid_assessment_brief';
    END IF;

    IF jsonb_array_length(NEW.input -> 'evidenceVersionIds') NOT BETWEEN 1 AND 25
        OR (mode = 'baseline' AND NOT (brief -> 'standards' ? 'ISO 41001'))
        OR (mode = 'targeted' AND jsonb_array_length(brief -> 'standards') < 1)
        OR (mode = 'discovery' AND jsonb_array_length(brief -> 'standards') <> 0)
        OR (mode <> 'baseline' AND (
            NOT COALESCE(length(btrim(brief ->> 'purpose')) BETWEEN 1 AND 4000, false)
            OR NOT COALESCE(length(btrim(brief ->> 'profile')) > 0, false)
        )) THEN
        RAISE EXCEPTION 'invalid_assessment_brief';
    END IF;

    INSERT INTO public.assessment_task_runs (task_id, consultant_id, project_id)
    VALUES (NEW.id, NEW.consultant_id, NEW.project_id);
    RETURN NEW;
END;
$$;

CREATE TRIGGER register_assessment_task AFTER INSERT ON public.agent_tasks
    FOR EACH ROW EXECUTE FUNCTION public.cliath_register_assessment_task();

-- The authorised worker obtains a scope from one persisted task. Holding the
-- lease and project locks through a short database transaction serialises
-- claiming and publication against closure, replacement and other workers.
CREATE FUNCTION public.cliath_access_assessment_task(target_task uuid, supplied_lease uuid)
RETURNS TABLE (status text, "leaseToken" uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    run public.assessment_task_runs%ROWTYPE;
    task public.agent_tasks%ROWTYPE;
    project_revision integer;
BEGIN
    SELECT * INTO run FROM public.assessment_task_runs WHERE task_id = target_task FOR UPDATE;
    IF NOT FOUND THEN
        status := 'missing';
        RETURN NEXT;
        RETURN;
    END IF;

    IF supplied_lease IS NOT NULL AND (run.lease_token IS DISTINCT FROM supplied_lease OR run.expires_at <= clock_timestamp()) THEN
        status := 'expired';
        RETURN NEXT;
        RETURN;
    END IF;

    PERFORM set_config('cliath.actor_id', run.consultant_id::text, true),
        set_config('cliath.project_id', run.project_id::text, true);

    SELECT record_version INTO project_revision FROM public.projects
    WHERE id = run.project_id AND state = 'open' FOR UPDATE;
    IF NOT FOUND THEN
        status := 'deferred';
        RETURN NEXT;
        RETURN;
    END IF;

    PERFORM 1 FROM public.user_accounts WHERE id = run.consultant_id AND role = 'consultant' AND state = 'active' FOR SHARE;
    IF NOT FOUND THEN
        status := 'deferred';
        RETURN NEXT;
        RETURN;
    END IF;

    SELECT * INTO task FROM public.agent_tasks WHERE id = target_task AND project_id = run.project_id FOR UPDATE;
    IF NOT FOUND THEN
        status := 'missing';
    ELSIF task.state IN ('succeeded', 'failed', 'cancelled') THEN
        status := task.state::text;
    ELSIF supplied_lease IS NULL AND run.expires_at > clock_timestamp() THEN
        status := 'busy';
    ELSIF supplied_lease IS NOT NULL AND run.expires_at <= clock_timestamp() THEN
        status := 'expired';
    ELSIF EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(task.input -> 'evidenceVersionIds') AS selected(version_id)
        WHERE NOT public.cliath_current_evidence_version(selected.version_id::uuid)
    ) OR (run.project_record_version IS NOT NULL AND project_revision <> run.project_record_version) THEN
        status := 'stale';
    ELSIF supplied_lease IS NOT NULL THEN
        status := 'authorised';
        "leaseToken" := supplied_lease;
    ELSIF run.attempts >= 3 THEN
        status := 'abandoned';
    ELSE
        UPDATE public.assessment_task_runs SET lease_token = gen_random_uuid(),
            expires_at = clock_timestamp() + interval '5 minutes', attempts = attempts + 1,
            project_record_version = project_revision
        WHERE task_id = target_task RETURNING lease_token INTO "leaseToken";
        status := 'claimed';
    END IF;
    RETURN NEXT;
END;
$$;

ALTER TABLE public.project_assessments ADD COLUMN summary text CHECK (length(summary) <= 8000);
ALTER TABLE public.project_assessments ADD COLUMN documents jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(documents) = 'array' AND jsonb_array_length(documents) <= 25);
ALTER TABLE public.project_assessments ADD COLUMN limitations jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(limitations) = 'array' AND jsonb_array_length(limitations) <= 50);
ALTER TABLE public.assessment_findings ADD COLUMN review_details jsonb
    CHECK (jsonb_typeof(review_details) = 'object');

CREATE FUNCTION public.cliath_guard_assessment_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.official_use_eligible AND EXISTS (
        SELECT 1 FROM public.agent_tasks AS task WHERE task.id = NEW.task_id
            AND task.input -> 'assessment' ->> 'mode' = 'discovery'
    ) THEN
        RAISE EXCEPTION 'Discovery assessments are for draft use only';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guard_assessment_mode BEFORE INSERT ON public.project_assessments
    FOR EACH ROW EXECUTE FUNCTION public.cliath_guard_assessment_mode();

REVOKE ALL ON FUNCTION public.cliath_register_assessment_task(), public.cliath_access_assessment_task(uuid, uuid),
    public.cliath_guard_assessment_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_access_assessment_task(uuid, uuid) TO cliath_worker;
GRANT INSERT (summary, documents, limitations) ON public.project_assessments TO cliath_worker;

COMMIT;
