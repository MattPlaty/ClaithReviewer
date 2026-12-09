BEGIN;

-- Ordinary closed projects are readable, but cannot receive new work or memory.
CREATE FUNCTION cliath_require_open_project() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.projects AS project
        WHERE project.id = NEW.project_id
            AND project.consultant_id = NEW.consultant_id
            AND project.client_workspace_id = NEW.client_workspace_id
            AND project.state = 'open'
    ) THEN
        RAISE EXCEPTION 'Project is unavailable for new work';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER open_project_memory BEFORE INSERT ON project_memory_entries
    FOR EACH ROW EXECUTE FUNCTION cliath_require_open_project();
CREATE TRIGGER open_project_task BEFORE INSERT ON agent_tasks
    FOR EACH ROW EXECUTE FUNCTION cliath_require_open_project();
CREATE TRIGGER open_project_evidence BEFORE INSERT ON evidence_versions
    FOR EACH ROW EXECUTE FUNCTION cliath_require_open_project();

-- A task's selected versions must already be ready inside this project. The
-- immutable input acts as a pinned version list, not a mutable document query.
CREATE FUNCTION cliath_validate_task_input() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    evidence_identifier text;
BEGIN
    IF NEW.task_type = 'evidence_review' THEN
        IF jsonb_typeof(NEW.input -> 'evidenceVersionIds') IS DISTINCT FROM 'array'
            OR jsonb_array_length(NEW.input -> 'evidenceVersionIds') = 0 THEN
            RAISE EXCEPTION 'Evidence review requires selected evidence versions';
        END IF;

        FOR evidence_identifier IN
            SELECT jsonb_array_elements_text(NEW.input -> 'evidenceVersionIds')
        LOOP
            IF NOT EXISTS (
                SELECT 1 FROM public.evidence_versions AS evidence
                WHERE evidence.id = evidence_identifier::uuid
                    AND evidence.consultant_id = NEW.consultant_id
                    AND evidence.client_workspace_id = NEW.client_workspace_id
                    AND evidence.project_id = NEW.project_id
                    AND evidence.state = 'ready'
            ) THEN
                RAISE EXCEPTION 'Selected evidence is unavailable';
            END IF;
        END LOOP;
    ELSIF jsonb_typeof(NEW.input -> 'question') IS DISTINCT FROM 'string'
        OR length(btrim(NEW.input ->> 'question')) NOT BETWEEN 1 AND 8000 THEN
        RAISE EXCEPTION 'A project question must contain bounded text';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER valid_task_input BEFORE INSERT ON agent_tasks
    FOR EACH ROW EXECUTE FUNCTION cliath_validate_task_input();

CREATE FUNCTION cliath_guard_task() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF (to_jsonb(NEW) - ARRAY['state', 'checkpoint'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state', 'checkpoint']) THEN
        RAISE EXCEPTION 'Task identity, assignment and input are immutable';
    END IF;

    IF OLD.state IN ('succeeded', 'failed', 'cancelled') THEN
        RAISE EXCEPTION 'Finished tasks are immutable';
    END IF;

    IF NEW.state <> OLD.state AND NOT (
        (OLD.state = 'pending_dispatch' AND NEW.state IN ('queued', 'running', 'cancelled')) OR
        (OLD.state = 'queued' AND NEW.state IN ('running', 'cancelled')) OR
        (OLD.state = 'running' AND NEW.state IN ('succeeded', 'failed', 'cancelled'))
    ) THEN
        RAISE EXCEPTION 'Invalid task state transition';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER task_integrity BEFORE UPDATE ON agent_tasks
    FOR EACH ROW EXECUTE FUNCTION cliath_guard_task();

CREATE FUNCTION cliath_guard_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
        RAISE EXCEPTION 'Original evidence references are immutable; create a new version';
    END IF;

    IF OLD.state <> NEW.state AND NOT (
        (OLD.state = 'unscanned' AND NEW.state IN ('extracting', 'quarantined', 'failed', 'withdrawn')) OR
        (OLD.state = 'extracting' AND NEW.state IN ('ready', 'quarantined', 'failed', 'withdrawn')) OR
        (OLD.state = 'ready' AND NEW.state IN ('quarantined', 'withdrawn')) OR
        (OLD.state = 'failed' AND NEW.state IN ('extracting', 'withdrawn')) OR
        (OLD.state = 'quarantined' AND NEW.state = 'withdrawn')
    ) THEN
        RAISE EXCEPTION 'Invalid evidence preparation state transition';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER evidence_version_integrity BEFORE UPDATE ON evidence_versions
    FOR EACH ROW EXECUTE FUNCTION cliath_guard_evidence();
CREATE TRIGGER extracted_chunks_immutable BEFORE UPDATE OR DELETE ON retrieval_chunks
    FOR EACH ROW EXECUTE FUNCTION cliath_reject_change();

-- Trigger functions are not a public application interface.
REVOKE ALL ON FUNCTION cliath_reject_change(), cliath_guard_project(),
    cliath_count_open_projects(), cliath_require_project_agent(),
    cliath_check_agent_template(), cliath_framework_child(),
    cliath_publish_framework(), cliath_update_search_vector(),
    cliath_require_open_project(), cliath_validate_task_input(),
    cliath_guard_task(), cliath_guard_evidence() FROM PUBLIC;

COMMIT;
