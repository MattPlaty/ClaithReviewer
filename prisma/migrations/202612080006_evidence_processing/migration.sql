BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cliath_evidence_processor') THEN
        CREATE ROLE cliath_evidence_processor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB
            NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = 'cliath_evidence_processor'
            AND (rolsuper OR rolreplication OR rolbypassrls)
    ) THEN
        RAISE EXCEPTION 'Evidence processing role requires restricted attributes' USING ERRCODE = '42501';
    END IF;
END;
$$;

ALTER ROLE cliath_evidence_processor NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO cliath_evidence_processor;

CREATE TABLE public.evidence_processing_jobs (
    evidence_version_id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    client_workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    available_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    lease_token uuid UNIQUE,
    project_record_version integer,
    completed_at timestamptz(6),
    outcome text CHECK (outcome IN ('ready', 'quarantined', 'integrity_mismatch', 'needs_ocr',
        'unreadable', 'limit_exceeded', 'unavailable', 'discarded')),
    scan_policy text CHECK (scan_policy IS NULL OR scan_policy = 'cliath-clamav-v1'),
    CONSTRAINT evidence_processing_job_original_fk
        FOREIGN KEY (consultant_id, client_workspace_id, project_id, evidence_version_id)
        REFERENCES public.evidence_versions (consultant_id, client_workspace_id, project_id, id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK ((completed_at IS NULL) = (outcome IS NULL)),
    CHECK ((lease_token IS NULL) = (project_record_version IS NULL)),
    CHECK (completed_at IS NULL OR lease_token IS NULL),
    CHECK ((outcome IS NOT DISTINCT FROM 'ready') = (scan_policy IS NOT NULL))
);

CREATE INDEX evidence_processing_available
    ON public.evidence_processing_jobs (available_at, evidence_version_id) WHERE completed_at IS NULL;

-- Only owner-run queue functions see this table across projects. The upload
-- service, processor login and assessment worker have no table privileges.
ALTER TABLE public.evidence_processing_jobs ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.cliath_enqueue_evidence_processing() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.media_type IN ('application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        AND EXISTS (SELECT 1 FROM public.project_evidence_uploads WHERE id = NEW.id) THEN
        INSERT INTO public.evidence_processing_jobs (evidence_version_id, consultant_id, client_workspace_id, project_id)
        VALUES (NEW.id, NEW.consultant_id, NEW.client_workspace_id, NEW.project_id);
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER enqueue_evidence_processing AFTER INSERT ON public.evidence_versions
    FOR EACH ROW EXECUTE FUNCTION public.cliath_enqueue_evidence_processing();

-- Existing staged uploads may predate this queue. These locks and owner-only
-- reads are confined to the migration transaction. No grants are changed.
ALTER TABLE public.evidence_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_evidence_uploads NO FORCE ROW LEVEL SECURITY;

INSERT INTO public.evidence_processing_jobs (evidence_version_id, consultant_id, client_workspace_id, project_id)
SELECT evidence.id, evidence.consultant_id, evidence.client_workspace_id, evidence.project_id
FROM public.evidence_versions AS evidence
JOIN public.project_evidence_uploads AS upload ON upload.id = evidence.id
WHERE evidence.state = 'unscanned' AND evidence.media_type IN ('application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

ALTER TABLE public.project_evidence_uploads FORCE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_versions FORCE ROW LEVEL SECURITY;

-- These helpers run under the lease's database-selected project scope. Lock
-- the project first, matching project closure and changes to its open count.
CREATE FUNCTION public.cliath_lock_processing_project(job public.evidence_processing_jobs) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    project_revision integer;
BEGIN
    PERFORM set_config('cliath.actor_id', job.consultant_id::text, true),
        set_config('cliath.project_id', job.project_id::text, true);

    SELECT record_version INTO project_revision FROM public.projects
    WHERE id = job.project_id AND state = 'open' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    PERFORM 1 FROM public.user_accounts WHERE id = job.consultant_id
        AND role = 'consultant' AND state = 'active' FOR SHARE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN project_revision;
END;
$$;

CREATE FUNCTION public.cliath_pending_evidence_original(target_version uuid) RETURNS public.evidence_versions
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT evidence.* FROM public.evidence_versions AS evidence
    WHERE evidence.id = target_version AND evidence.state IN ('unscanned', 'extracting')
        AND NOT EXISTS (SELECT 1 FROM public.evidence_versions AS newer
            WHERE newer.project_id = evidence.project_id AND newer.document_id = evidence.document_id
                AND newer.version > evidence.version);
$$;

CREATE FUNCTION public.cliath_claim_evidence_processing() RETURNS TABLE (
    "leaseToken" uuid, bucket text, object text, generation text, "byteSize" integer, sha256 text, "mediaType" text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    job public.evidence_processing_jobs%ROWTYPE;
    original public.evidence_versions%ROWTYPE;
    project_revision integer;
BEGIN
    -- One project lock per transaction. A row with no lease means the caller
    -- can try the next entry in a fresh transaction without opening storage.
    SELECT * INTO job FROM public.evidence_processing_jobs
    WHERE completed_at IS NULL AND available_at <= clock_timestamp()
    ORDER BY available_at, evidence_version_id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    project_revision := public.cliath_lock_processing_project(job);
    IF project_revision IS NULL THEN
        UPDATE public.evidence_processing_jobs
        SET available_at = clock_timestamp() + interval '5 minutes', lease_token = NULL, project_record_version = NULL
        WHERE evidence_version_id = job.evidence_version_id;
        RETURN NEXT;
        RETURN;
    END IF;

    original := public.cliath_pending_evidence_original(job.evidence_version_id);
    IF original.id IS NULL OR job.attempts = 3 THEN
        IF original.id IS NOT NULL THEN
            UPDATE public.evidence_versions SET state = 'failed' WHERE id = original.id;
        END IF;
        UPDATE public.evidence_processing_jobs
        SET completed_at = clock_timestamp(), lease_token = NULL, project_record_version = NULL,
            outcome = CASE WHEN original.id IS NULL THEN 'discarded' ELSE 'unavailable' END
        WHERE evidence_version_id = job.evidence_version_id;
        RETURN NEXT;
        RETURN;
    END IF;

    UPDATE public.evidence_processing_jobs
    SET attempts = attempts + 1, available_at = clock_timestamp() + interval '3 minutes',
        lease_token = gen_random_uuid(), project_record_version = project_revision
    WHERE evidence_version_id = job.evidence_version_id
    RETURNING lease_token INTO "leaseToken";

    UPDATE public.evidence_versions SET state = 'extracting' WHERE id = original.id;
    RETURN QUERY SELECT "leaseToken", original.storage_bucket, original.storage_object,
        original.storage_generation, original.byte_size::integer, original.source_sha256::text, original.media_type;
END;
$$;

CREATE FUNCTION public.cliath_finish_evidence_processing(claim_token uuid, result text, parsed jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    job public.evidence_processing_jobs%ROWTYPE;
    original public.evidence_versions%ROWTYPE;
    project_revision integer;
    anchor_pattern text;
    extracts jsonb;
BEGIN
    SELECT * INTO job FROM public.evidence_processing_jobs
    WHERE lease_token = claim_token AND completed_at IS NULL AND available_at > clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'ignored';
    END IF;

    project_revision := public.cliath_lock_processing_project(job);
    IF project_revision IS DISTINCT FROM job.project_record_version THEN
        UPDATE public.evidence_processing_jobs
        SET available_at = clock_timestamp() + interval '1 minute', lease_token = NULL,
            project_record_version = NULL, attempts = attempts - 1
        WHERE evidence_version_id = job.evidence_version_id;
        RETURN 'deferred';
    END IF;
    IF job.available_at <= clock_timestamp() THEN
        RETURN 'ignored';
    END IF;

    original := public.cliath_pending_evidence_original(job.evidence_version_id);
    IF original.id IS NULL THEN
        result := 'discarded';
    ELSIF result = 'retry' AND job.attempts < 3 THEN
        UPDATE public.evidence_processing_jobs
        SET available_at = clock_timestamp() + interval '1 minute' * job.attempts,
            lease_token = NULL, project_record_version = NULL
        WHERE evidence_version_id = job.evidence_version_id;
        RETURN 'retry';
    ELSIF result = 'retry' THEN
        result := 'unavailable';
    END IF;

    IF result = 'ready' THEN
        extracts := parsed -> 'extracts';
        IF parsed ->> 'sourceSha256' IS DISTINCT FROM original.source_sha256::text
            OR parsed ->> 'byteSize' IS DISTINCT FROM original.byte_size::text
            OR parsed ->> 'mediaType' IS DISTINCT FROM original.media_type
            OR parsed ->> 'extractionVersion' IS DISTINCT FROM 'cliath-evidence-extractor/1'
            OR parsed ->> 'scanPolicy' IS DISTINCT FROM 'cliath-clamav-v1'
            OR parsed -> 'pdfPagesWithoutText' IS DISTINCT FROM '[]'::jsonb
            OR jsonb_typeof(extracts) IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'invalid_evidence_processing_result';
        END IF;

        anchor_pattern := CASE original.media_type
            WHEN 'application/pdf' THEN '^page:[1-9][0-9]{0,2}(:part:[1-9][0-9]{0,3})?$'
            WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                THEN '^paragraph:[1-9][0-9]{0,7}(:part:[1-9][0-9]{0,3})?$'
            ELSE '^sheet:[1-9][0-9]{0,3}:row:[1-9][0-9]{0,6}(:part:[1-9][0-9]{0,3})?$'
        END;

        IF jsonb_array_length(extracts) NOT BETWEEN 1 AND 2000 OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(extracts) AS snippet
            WHERE jsonb_typeof(snippet -> 'anchor') IS DISTINCT FROM 'string'
                OR jsonb_typeof(snippet -> 'content') IS DISTINCT FROM 'string'
                OR snippet ->> 'anchor' !~ anchor_pattern
                OR length(btrim(snippet ->> 'content')) NOT BETWEEN 1 AND 2000
        ) OR (SELECT sum(octet_length(snippet ->> 'content')) FROM jsonb_array_elements(extracts) AS snippet) > 1048576
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(extracts) AS snippet
            GROUP BY snippet ->> 'anchor' HAVING count(*) > 1) THEN
            RAISE EXCEPTION 'invalid_evidence_processing_result';
        END IF;

        INSERT INTO public.retrieval_chunks (id, consultant_id, client_workspace_id, project_id, evidence_version_id,
            source_anchor, content, embedding_model, embedding_version)
        SELECT gen_random_uuid(), original.consultant_id, original.client_workspace_id, original.project_id,
            original.id, snippet ->> 'anchor', snippet ->> 'content', 'none', parsed ->> 'extractionVersion'
        FROM jsonb_array_elements(extracts) AS snippet;
        UPDATE public.evidence_versions SET state = 'ready' WHERE id = original.id;
    ELSIF result IN ('integrity_mismatch', 'quarantined') THEN
        UPDATE public.evidence_versions SET state = 'quarantined' WHERE id = original.id;
    ELSIF result IN ('needs_ocr', 'unreadable', 'limit_exceeded', 'unavailable') THEN
        UPDATE public.evidence_versions SET state = 'failed' WHERE id = original.id;
    ELSIF result IS DISTINCT FROM 'discarded' OR original.id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_evidence_processing_result';
    END IF;

    UPDATE public.evidence_processing_jobs
    SET completed_at = clock_timestamp(), lease_token = NULL, project_record_version = NULL, outcome = result,
        scan_policy = CASE WHEN result = 'ready' THEN parsed ->> 'scanPolicy' END
    WHERE evidence_version_id = job.evidence_version_id;
    RETURN result;
END;
$$;

CREATE FUNCTION public.cliath_evidence_processing_outcomes(target_project uuid) RETURNS TABLE (evidence_version_id uuid, outcome text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT job.evidence_version_id, job.outcome FROM public.evidence_processing_jobs AS job
    WHERE job.project_id = target_project AND job.outcome IS NOT NULL
        AND public.cliath_can_read_project(job.consultant_id, job.project_id);
$$;

REVOKE ALL ON FUNCTION public.cliath_enqueue_evidence_processing(),
    public.cliath_lock_processing_project(public.evidence_processing_jobs),
    public.cliath_pending_evidence_original(uuid), public.cliath_claim_evidence_processing(),
    public.cliath_finish_evidence_processing(uuid, text, jsonb), public.cliath_evidence_processing_outcomes(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.cliath_claim_evidence_processing(),
    public.cliath_finish_evidence_processing(uuid, text, jsonb) TO cliath_evidence_processor;
GRANT EXECUTE ON FUNCTION public.cliath_evidence_processing_outcomes(uuid) TO cliath_application;

COMMIT;
