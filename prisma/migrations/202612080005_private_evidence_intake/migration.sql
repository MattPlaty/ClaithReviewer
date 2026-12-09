BEGIN;

CREATE TABLE public.project_evidence_uploads (
    id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    client_workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    request_id uuid NOT NULL,
    document_id uuid NOT NULL,
    base_version_id uuid,
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
    media_type text NOT NULL CHECK (media_type IN (
        'text/plain', 'text/markdown', 'text/csv', 'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )),
    byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 8388608),
    source_sha256 char(64) NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    storage_bucket text NOT NULL CHECK (storage_bucket ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'),
    storage_object text NOT NULL CHECK (storage_object = 'projects/' || project_id || '/evidence/' || id),
    created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT evidence_upload_request UNIQUE (consultant_id, project_id, request_id),
    CONSTRAINT evidence_upload_project_fk FOREIGN KEY (consultant_id, client_workspace_id, project_id)
        REFERENCES public.projects (consultant_id, client_workspace_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT evidence_upload_base_fk FOREIGN KEY (consultant_id, client_workspace_id, project_id, base_version_id)
        REFERENCES public.evidence_versions (consultant_id, client_workspace_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

ALTER TABLE public.project_evidence_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_evidence_uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY evidence_upload_visibility ON public.project_evidence_uploads
    USING (public.cliath_can_read_project(consultant_id, project_id))
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id));
CREATE TRIGGER evidence_upload_requires_open_project BEFORE INSERT ON public.project_evidence_uploads
    FOR EACH ROW EXECUTE FUNCTION public.cliath_require_open_project();
CREATE TRIGGER evidence_upload_immutable BEFORE UPDATE OR DELETE ON public.project_evidence_uploads
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();
GRANT SELECT, INSERT ON public.project_evidence_uploads TO cliath_application;

-- The application can finalise only its own reservation. It does not receive
-- direct writes to original evidence metadata or extracted text.
CREATE FUNCTION public.cliath_finish_evidence_upload(upload_id uuid, generation_id text, extracts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    upload public.project_evidence_uploads%ROWTYPE;
    previous_version public.evidence_versions%ROWTYPE;
    project_state public."ProjectState";
BEGIN
    SELECT * INTO upload FROM public.project_evidence_uploads WHERE id = upload_id;
    IF NOT FOUND OR NOT public.cliath_can_read_project(upload.consultant_id, upload.project_id) THEN
        RAISE EXCEPTION 'evidence_upload_unavailable';
    END IF;

    SELECT state INTO project_state FROM public.projects WHERE id = upload.project_id FOR UPDATE;
    IF project_state IS DISTINCT FROM 'open' THEN
        RAISE EXCEPTION 'evidence_project_not_open';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.evidence_versions WHERE id = upload.id AND storage_generation = generation_id
    ) THEN
        RETURN;
    END IF;

    SELECT * INTO previous_version FROM public.evidence_versions
    WHERE project_id = upload.project_id AND document_id = upload.document_id
    ORDER BY version DESC LIMIT 1;
    IF previous_version.id IS DISTINCT FROM upload.base_version_id THEN
        RAISE EXCEPTION 'evidence_base_changed';
    END IF;

    IF generation_id IS NULL OR generation_id !~ '^[1-9][0-9]{0,29}$' OR
        jsonb_typeof(extracts) IS DISTINCT FROM 'array' OR jsonb_array_length(extracts) > 2000 THEN
        RAISE EXCEPTION 'evidence_upload_metadata_invalid';
    END IF;
    IF (upload.media_type IN ('text/plain', 'text/markdown', 'text/csv')) <> (jsonb_array_length(extracts) > 0)
        OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(extracts) AS snippet
            WHERE COALESCE(snippet ->> 'anchor', '') !~ '^line:[1-9][0-9]*(:col:[1-9][0-9]*)?$'
                OR COALESCE(length(btrim(snippet ->> 'content')), 0) NOT BETWEEN 1 AND 4000
        ) THEN
        RAISE EXCEPTION 'evidence_upload_extract_invalid';
    END IF;

    INSERT INTO public.evidence_versions (
        id, consultant_id, client_workspace_id, project_id, document_id, version, title, media_type,
        byte_size, source_sha256, storage_bucket, storage_object, storage_generation
    ) VALUES (
        upload.id, upload.consultant_id, upload.client_workspace_id, upload.project_id, upload.document_id,
        COALESCE(previous_version.version, 0) + 1, upload.filename, upload.media_type, upload.byte_size,
        upload.source_sha256, upload.storage_bucket, upload.storage_object, generation_id
    );

    IF jsonb_array_length(extracts) > 0 THEN
        UPDATE public.evidence_versions SET state = 'extracting' WHERE id = upload.id;
        INSERT INTO public.retrieval_chunks (
            id, consultant_id, client_workspace_id, project_id, evidence_version_id,
            source_anchor, content, embedding_model, embedding_version
        )
        SELECT gen_random_uuid(), upload.consultant_id, upload.client_workspace_id, upload.project_id,
            upload.id, snippet ->> 'anchor', snippet ->> 'content', 'none', 'utf8-lines-v1'
        FROM jsonb_array_elements(extracts) AS snippet;
        UPDATE public.evidence_versions SET state = 'ready' WHERE id = upload.id;
    END IF;
END;
$$;

CREATE FUNCTION public.cliath_withdraw_evidence(target_version uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    evidence_project uuid;
BEGIN
    SELECT project_id INTO evidence_project FROM public.evidence_versions WHERE id = target_version;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    PERFORM 1 FROM public.projects WHERE id = evidence_project FOR UPDATE;

    UPDATE public.evidence_versions AS evidence
    SET state = 'withdrawn'
    WHERE evidence.id = target_version
        AND public.cliath_can_read_project(evidence.consultant_id, evidence.project_id);
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.cliath_finish_evidence_upload(uuid, text, jsonb), public.cliath_withdraw_evidence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_finish_evidence_upload(uuid, text, jsonb), public.cliath_withdraw_evidence(uuid)
    TO cliath_application;

-- A newer version invalidates the old source for both new tasks and citations.
CREATE OR REPLACE FUNCTION public.cliath_validate_task_input() RETURNS trigger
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
            IF NOT public.cliath_current_evidence_version(evidence_identifier::uuid)
                OR NOT EXISTS (
                    SELECT 1 FROM public.evidence_versions AS evidence
                    WHERE evidence.id = evidence_identifier::uuid
                        AND evidence.consultant_id = NEW.consultant_id
                        AND evidence.client_workspace_id = NEW.client_workspace_id
                        AND evidence.project_id = NEW.project_id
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

COMMIT;
