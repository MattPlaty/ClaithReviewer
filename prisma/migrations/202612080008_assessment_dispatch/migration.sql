BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cliath_assessment_dispatcher') THEN
        CREATE ROLE cliath_assessment_dispatcher NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB
            NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cliath_assessment_dispatcher'
        AND (rolsuper OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'Assessment dispatcher requires restricted role attributes' USING ERRCODE = '42501';
    END IF;
END;
$$;

ALTER ROLE cliath_assessment_dispatcher NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO cliath_assessment_dispatcher;

ALTER TABLE public.assessment_task_runs
    ADD COLUMN dispatch_due_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN dispatch_claim_token uuid UNIQUE,
    ADD COLUMN dispatch_generation integer NOT NULL DEFAULT 1 CHECK (dispatch_generation >= 1),
    ADD COLUMN dispatch_retry_count smallint NOT NULL DEFAULT 0 CHECK (dispatch_retry_count BETWEEN 0 AND 6),
    ADD COLUMN last_enqueued_at timestamptz(6),
    ADD COLUMN finished_at timestamptz(6);

CREATE INDEX assessment_dispatch_due ON public.assessment_task_runs (dispatch_due_at, task_id) WHERE finished_at IS NULL;

-- Already-finished tasks from the preceding schema must not be re-enqueued.
-- Both changes to the table owner's access are in this migration transaction.
ALTER TABLE public.agent_tasks NO FORCE ROW LEVEL SECURITY;
UPDATE public.assessment_task_runs AS run SET finished_at = clock_timestamp()
FROM public.agent_tasks AS task WHERE task.id = run.task_id AND task.state IN ('succeeded', 'failed', 'cancelled');
ALTER TABLE public.agent_tasks FORCE ROW LEVEL SECURITY;

CREATE FUNCTION public.cliath_close_assessment_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.state IN ('succeeded', 'failed', 'cancelled') AND NEW.input ? 'assessment' THEN
        UPDATE public.assessment_task_runs SET finished_at = clock_timestamp(), dispatch_claim_token = NULL
        WHERE task_id = NEW.id AND consultant_id = NEW.consultant_id AND project_id = NEW.project_id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER close_assessment_dispatch AFTER UPDATE OF state ON public.agent_tasks
    FOR EACH ROW EXECUTE FUNCTION public.cliath_close_assessment_dispatch();

CREATE FUNCTION public.cliath_claim_assessment_dispatch()
RETURNS TABLE (status text, "taskId" uuid, "dispatchToken" uuid, generation integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    run public.assessment_task_runs%ROWTYPE;
BEGIN
    SELECT * INTO run FROM public.assessment_task_runs
    WHERE finished_at IS NULL AND dispatch_due_at <= clock_timestamp()
        AND (expires_at IS NULL OR expires_at <= clock_timestamp())
    ORDER BY dispatch_due_at, task_id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    PERFORM set_config('cliath.actor_id', run.consultant_id::text, true),
        set_config('cliath.project_id', run.project_id::text, true);

    IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = run.project_id AND state = 'open') THEN
        UPDATE public.assessment_task_runs SET dispatch_due_at = clock_timestamp() + interval '15 minutes', dispatch_claim_token = NULL
        WHERE task_id = run.task_id;
        status := 'deferred';
        RETURN NEXT;
        RETURN;
    END IF;

    -- Uncertain creates reuse the same generation. A previously confirmed
    -- delivery that never finished receives a fresh Cloud Tasks name.
    UPDATE public.assessment_task_runs
    SET dispatch_generation = dispatch_generation + CASE WHEN last_enqueued_at IS NULL THEN 0 ELSE 1 END,
        last_enqueued_at = NULL, dispatch_claim_token = gen_random_uuid(),
        dispatch_due_at = clock_timestamp() + interval '45 seconds'
    WHERE task_id = run.task_id
    RETURNING task_id, dispatch_claim_token, dispatch_generation INTO "taskId", "dispatchToken", generation;
    status := 'claimed';
    RETURN NEXT;
END;
$$;

CREATE FUNCTION public.cliath_finish_assessment_dispatch(claim_token uuid, enqueued boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    run public.assessment_task_runs%ROWTYPE;
BEGIN
    SELECT * INTO run FROM public.assessment_task_runs
    WHERE dispatch_claim_token = claim_token AND finished_at IS NULL
        AND dispatch_due_at > clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF enqueued IS TRUE THEN
        UPDATE public.assessment_task_runs SET last_enqueued_at = clock_timestamp(), dispatch_retry_count = 0,
            dispatch_claim_token = NULL,
            dispatch_due_at = clock_timestamp() + CASE WHEN run.dispatch_generation < 3
                THEN interval '35 minutes' ELSE interval '6 hours' END
        WHERE task_id = run.task_id;

        PERFORM set_config('cliath.actor_id', run.consultant_id::text, true),
            set_config('cliath.project_id', run.project_id::text, true);

        -- A worker can begin before the API create call returns. Leave a
        -- running or completed assessment on its existing state.
        UPDATE public.agent_tasks SET state = 'queued'
        WHERE id = run.task_id AND project_id = run.project_id AND state = 'pending_dispatch';
    ELSE
        UPDATE public.assessment_task_runs SET dispatch_retry_count = least(6, dispatch_retry_count + 1),
            dispatch_claim_token = NULL,
            dispatch_due_at = clock_timestamp() + CASE run.dispatch_retry_count
                WHEN 0 THEN interval '1 minute' WHEN 1 THEN interval '2 minutes'
                WHEN 2 THEN interval '4 minutes' WHEN 3 THEN interval '8 minutes'
                ELSE interval '15 minutes' END
        WHERE task_id = run.task_id;
    END IF;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.cliath_close_assessment_dispatch(), public.cliath_claim_assessment_dispatch(),
    public.cliath_finish_assessment_dispatch(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_claim_assessment_dispatch(),
    public.cliath_finish_assessment_dispatch(uuid, boolean) TO cliath_assessment_dispatcher;

COMMIT;
