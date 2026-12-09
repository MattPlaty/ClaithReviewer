BEGIN;

-- Only a separately qualified producer may mark an assessment eligible for official use.
ALTER TABLE public.project_assessments ADD COLUMN official_use_eligible boolean NOT NULL DEFAULT false;
REVOKE INSERT ON public.project_assessments FROM cliath_worker;
GRANT INSERT (id, consultant_id, client_workspace_id, project_id, task_id, title)
    ON public.project_assessments TO cliath_worker;

CREATE TABLE public.assessment_report_versions (
    id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    assessment_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    status text NOT NULL CHECK (status IN ('draft', 'issued')),
    title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    document_control jsonb NOT NULL CHECK (jsonb_typeof(document_control) = 'object'),
    source_state jsonb NOT NULL CHECK (jsonb_typeof(source_state) = 'array'),
    sections jsonb NOT NULL CHECK (jsonb_typeof(sections) = 'array' AND jsonb_array_length(sections) = 32
        AND octet_length(sections::text) <= 2097152),
    issued_by text CHECK (
        (status = 'draft' AND issued_by IS NULL)
        OR (status = 'issued' AND issued_by IS NOT NULL AND length(btrim(issued_by)) BETWEEN 1 AND 200)
    ),
    created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT assessment_report_sequence UNIQUE (assessment_id, version),
    CONSTRAINT report_assessment_fk FOREIGN KEY (consultant_id, project_id, assessment_id)
        REFERENCES public.project_assessments (consultant_id, project_id, id) ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Findings and citations are immutable. The latest decision revision and the
-- current evidence flag are enough to detect a changed basis for this report.
CREATE FUNCTION public.cliath_report_source_state(target_assessment uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'findingId', finding.id,
            'reviewRevision', COALESCE(latest.revision, 0),
            'evidenceCurrent', public.cliath_finding_reviewable(finding.id)
        ) ORDER BY finding.position
    ), '[]'::jsonb)
    FROM public.assessment_findings AS finding
    LEFT JOIN LATERAL (
        SELECT revision FROM public.assessment_reviews WHERE finding_id = finding.id
        ORDER BY revision DESC LIMIT 1
    ) AS latest ON true
    WHERE finding.assessment_id = target_assessment;
$$;

REVOKE ALL ON FUNCTION public.cliath_report_source_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_report_source_state(uuid) TO cliath_application;

ALTER TABLE public.assessment_report_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assessment_report_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY report_visibility ON public.assessment_report_versions FOR SELECT
    USING (public.cliath_can_read_project(consultant_id, project_id));

CREATE POLICY report_creation ON public.assessment_report_versions FOR INSERT TO cliath_application
    WITH CHECK (
        public.cliath_can_read_project(consultant_id, project_id)
        AND EXISTS (
            SELECT 1 FROM public.projects AS project
            WHERE project.id = assessment_report_versions.project_id AND project.state = 'open'
        )
        AND version = COALESCE((
            SELECT max(previous.version) FROM public.assessment_report_versions AS previous
            WHERE previous.assessment_id = assessment_report_versions.assessment_id
        ), 0) + 1
        AND (
            status = 'draft'
            OR (
                EXISTS (
                    SELECT 1 FROM public.project_assessments AS assessment
                    JOIN public.agent_tasks AS task ON task.id = assessment.task_id
                    WHERE assessment.id = assessment_report_versions.assessment_id
                        AND assessment.official_use_eligible AND task.state = 'succeeded'
                )
                AND EXISTS (
                    SELECT 1 FROM public.user_accounts AS issuer
                    WHERE issuer.id = public.cliath_actor_id() AND issuer.display_name = assessment_report_versions.issued_by
                        AND issuer.display_name = assessment_report_versions.document_control ->> 'approvedBy'
                )
                AND EXISTS (
                    SELECT 1 FROM public.assessment_report_versions AS previous
                    WHERE previous.assessment_id = assessment_report_versions.assessment_id
                        AND previous.version = assessment_report_versions.version - 1 AND previous.status = 'draft'
                        AND previous.source_state = assessment_report_versions.source_state
                        AND previous.document_control = assessment_report_versions.document_control
                        AND previous.sections = assessment_report_versions.sections
                        AND previous.title = assessment_report_versions.title
                )
                AND source_state = public.cliath_report_source_state(assessment_id)
                AND jsonb_array_length(source_state) > 0
                AND NOT EXISTS (
                    SELECT 1 FROM unnest(ARRAY[
                        'reference', 'organisation', 'preparedBy', 'reviewedBy', 'reviewDate', 'reportDate',
                        'approvedBy', 'qaBy', 'objective', 'scope'
                    ]) AS required(field)
                    WHERE COALESCE(lower(btrim(assessment_report_versions.document_control ->> required.field)), '')
                        IN ('', 'unassigned', 'organisation not supplied', 'not supplied')
                )
                AND NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(assessment_report_versions.source_state) AS finding
                    WHERE (finding ->> 'reviewRevision')::integer <= 0 OR finding ->> 'evidenceCurrent' <> 'true'
                )
            )
        )
    );

CREATE TRIGGER immutable_assessment_report BEFORE UPDATE OR DELETE ON public.assessment_report_versions
    FOR EACH ROW EXECUTE FUNCTION public.cliath_reject_change();

GRANT SELECT, INSERT ON public.assessment_report_versions TO cliath_application;
COMMIT;
