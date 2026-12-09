BEGIN;

CREATE UNIQUE INDEX retrieval_chunk_project_identity
    ON public.retrieval_chunks (consultant_id, project_id, id);

CREATE TABLE public.project_assessments (
    id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    client_workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    task_id uuid NOT NULL UNIQUE,
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT assessment_project_identity UNIQUE (consultant_id, project_id, id),
    CONSTRAINT assessment_project_fk FOREIGN KEY (consultant_id, client_workspace_id, project_id)
        REFERENCES public.projects (consultant_id, client_workspace_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT assessment_task_fk FOREIGN KEY (consultant_id, project_id, task_id)
        REFERENCES public.agent_tasks (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX assessment_project_order ON public.project_assessments (project_id, created_at DESC, id DESC);

CREATE TABLE public.assessment_findings (
    id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    assessment_id uuid NOT NULL,
    position integer NOT NULL CHECK (position > 0),
    criterion_reference text NOT NULL CHECK (length(btrim(criterion_reference)) BETWEEN 1 AND 500),
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    outcome text NOT NULL CHECK (outcome IN ('demonstrated', 'partly demonstrated', 'not demonstrated', 'unknown')),
    interpretation text NOT NULL CHECK (length(btrim(interpretation)) BETWEEN 1 AND 8000),
    action text NOT NULL CHECK (length(btrim(action)) BETWEEN 1 AND 8000),
    CONSTRAINT finding_project_identity UNIQUE (consultant_id, project_id, id),
    CONSTRAINT finding_assessment_order UNIQUE (assessment_id, position),
    CONSTRAINT finding_assessment_fk FOREIGN KEY (consultant_id, project_id, assessment_id)
        REFERENCES public.project_assessments (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE public.assessment_citations (
    finding_id uuid NOT NULL,
    chunk_id uuid NOT NULL,
    consultant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    PRIMARY KEY (finding_id, chunk_id),
    CONSTRAINT citation_finding_fk FOREIGN KEY (consultant_id, project_id, finding_id)
        REFERENCES public.assessment_findings (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT citation_chunk_fk FOREIGN KEY (consultant_id, project_id, chunk_id)
        REFERENCES public.retrieval_chunks (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE public.assessment_reviews (
    finding_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    consultant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    reviewer_name text NOT NULL CHECK (length(btrim(reviewer_name)) BETWEEN 1 AND 200),
    review_date date NOT NULL,
    decision text NOT NULL CHECK (decision IN ('accepted', 'accepted-with-amendment', 'rejected')),
    note text NOT NULL CHECK (length(note) <= 8000 AND (decision = 'accepted' OR length(btrim(note)) > 0)),
    created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (finding_id, revision),
    CONSTRAINT review_finding_fk FOREIGN KEY (consultant_id, project_id, finding_id)
        REFERENCES public.assessment_findings (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

-- A replaced version stays stale even if its replacement is later withdrawn.
CREATE FUNCTION public.cliath_current_evidence_version(version_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.evidence_versions AS evidence
        WHERE evidence.id = version_id AND evidence.state = 'ready'
            AND NOT EXISTS (
                SELECT 1 FROM public.evidence_versions AS newer
                WHERE newer.project_id = evidence.project_id
                    AND newer.document_id = evidence.document_id AND newer.version > evidence.version
            )
    );
$$;

CREATE FUNCTION public.cliath_finding_reviewable(target_finding uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.assessment_findings AS finding
        JOIN public.project_assessments AS assessment ON assessment.id = finding.assessment_id
        JOIN public.agent_tasks AS task ON task.id = assessment.task_id
        WHERE finding.id = target_finding AND task.state = 'succeeded'
            AND EXISTS (
                SELECT 1 FROM public.assessment_citations WHERE finding_id = finding.id
            )
            AND NOT EXISTS (
                SELECT 1 FROM public.assessment_citations AS citation
                JOIN public.retrieval_chunks AS chunk ON chunk.id = citation.chunk_id
                WHERE citation.finding_id = finding.id
                    AND NOT public.cliath_current_evidence_version(chunk.evidence_version_id)
            )
    );
$$;

REVOKE ALL ON FUNCTION public.cliath_current_evidence_version(uuid), public.cliath_finding_reviewable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_current_evidence_version(uuid) TO cliath_application, cliath_worker;
GRANT EXECUTE ON FUNCTION public.cliath_finding_reviewable(uuid) TO cliath_application;

DO $$
DECLARE
    private_table text;
BEGIN
    FOREACH private_table IN ARRAY ARRAY['project_assessments', 'assessment_findings', 'assessment_citations', 'assessment_reviews']
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', private_table);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', private_table);
        EXECUTE format(
            'CREATE POLICY assessment_visibility ON public.%I FOR SELECT USING (public.cliath_can_read_project(consultant_id, project_id))',
            private_table
        );
    END LOOP;
END;
$$;

-- Workers can write a result only while its evidence review task is running.
CREATE POLICY assessment_worker_creation ON public.project_assessments FOR INSERT TO cliath_worker
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id)
        AND EXISTS (
            SELECT 1 FROM public.agent_tasks AS task WHERE task.id = project_assessments.task_id
                AND task.state = 'running' AND task.task_type = 'evidence_review'
        ));
CREATE TRIGGER assessment_requires_open_project BEFORE INSERT ON public.project_assessments
    FOR EACH ROW EXECUTE FUNCTION public.cliath_require_open_project();

CREATE POLICY finding_worker_creation ON public.assessment_findings FOR INSERT TO cliath_worker
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id)
        AND EXISTS (
            SELECT 1 FROM public.project_assessments AS assessment
            JOIN public.agent_tasks AS task ON task.id = assessment.task_id
            WHERE assessment.id = assessment_findings.assessment_id AND task.state = 'running'
        ));

CREATE POLICY citation_worker_creation ON public.assessment_citations FOR INSERT TO cliath_worker
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id)
        AND EXISTS (
            SELECT 1 FROM public.assessment_findings AS finding
            JOIN public.project_assessments AS assessment ON assessment.id = finding.assessment_id
            JOIN public.agent_tasks AS task ON task.id = assessment.task_id
            JOIN public.retrieval_chunks AS chunk ON chunk.id = assessment_citations.chunk_id
            WHERE finding.id = assessment_citations.finding_id AND task.state = 'running'
                AND (task.input -> 'evidenceVersionIds') ? chunk.evidence_version_id::text
                AND public.cliath_current_evidence_version(chunk.evidence_version_id)
        ));

CREATE POLICY reviewer_creation ON public.assessment_reviews FOR INSERT TO cliath_application
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id)
        AND public.cliath_finding_reviewable(finding_id)
        AND EXISTS (
            SELECT 1 FROM public.projects AS project
                JOIN public.user_accounts AS reviewer ON reviewer.id = project.consultant_id
            WHERE project.id = assessment_reviews.project_id AND project.state = 'open'
                AND reviewer.id = public.cliath_actor_id()
                AND reviewer.display_name = assessment_reviews.reviewer_name
        ));

-- Preserve the assessment, its citations and each decision as separate history.
CREATE TRIGGER immutable_assessment BEFORE UPDATE OR DELETE ON public.project_assessments
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();
CREATE TRIGGER immutable_finding BEFORE UPDATE OR DELETE ON public.assessment_findings
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();
CREATE TRIGGER immutable_citation BEFORE UPDATE OR DELETE ON public.assessment_citations
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();
CREATE TRIGGER immutable_review BEFORE UPDATE OR DELETE ON public.assessment_reviews
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();

GRANT SELECT ON public.project_assessments, public.assessment_findings, public.assessment_citations
    TO cliath_application, cliath_worker;
GRANT INSERT ON public.project_assessments, public.assessment_findings, public.assessment_citations TO cliath_worker;
GRANT SELECT, INSERT ON public.assessment_reviews TO cliath_application;

COMMIT;
