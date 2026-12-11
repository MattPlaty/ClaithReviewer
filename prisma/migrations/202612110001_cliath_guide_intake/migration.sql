BEGIN;

-- Accept the provisional guide before switching the web and worker. The existing
-- baseline check also keeps the old web revision usable during rollout and rollback.
CREATE OR REPLACE FUNCTION public.cliath_register_assessment_task() RETURNS trigger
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
        OR (mode = 'baseline' AND NOT (
            brief -> 'standards' = '["Cliath Guide"]'::jsonb
            OR brief -> 'standards' ? 'ISO 41001'
        ))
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

COMMIT;
