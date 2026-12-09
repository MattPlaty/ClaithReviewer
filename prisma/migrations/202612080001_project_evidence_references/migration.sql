BEGIN;

-- A manual reference is private project preparation metadata. Only verified
-- file versions can be selected by the evidence-review task service.
CREATE TABLE public.project_evidence_references (
    id uuid PRIMARY KEY,
    consultant_id uuid NOT NULL,
    client_workspace_id uuid NOT NULL,
    project_id uuid NOT NULL,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
    evidence_type text NOT NULL CHECK (evidence_type IN (
        'Policy or procedure', 'Maintenance record', 'Inspection or audit',
        'Training record', 'Asset information', 'Other'
    )),
    source_reference text NOT NULL CHECK (char_length(btrim(source_reference)) BETWEEN 1 AND 500),
    note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 3000),
    created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT project_evidence_references_project_fk FOREIGN KEY (consultant_id, client_workspace_id, project_id)
        REFERENCES public.projects(consultant_id, client_workspace_id, id)
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX project_evidence_reference_order
    ON public.project_evidence_references(project_id, created_at DESC, id DESC);

ALTER TABLE public.project_evidence_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_evidence_references FORCE ROW LEVEL SECURITY;

CREATE POLICY project_reference_visibility ON public.project_evidence_references
    FOR SELECT TO cliath_application
    USING (public.cliath_can_read_project(consultant_id, project_id));

CREATE POLICY project_reference_creation ON public.project_evidence_references
    FOR INSERT TO cliath_application
    WITH CHECK (public.cliath_can_read_project(consultant_id, project_id));

CREATE TRIGGER evidence_reference_requires_open_project
    BEFORE INSERT ON public.project_evidence_references
    FOR EACH ROW EXECUTE FUNCTION public.cliath_require_open_project();

GRANT SELECT ON public.project_evidence_references TO cliath_application;
GRANT INSERT (id, consultant_id, client_workspace_id, project_id, title, evidence_type, source_reference, note)
    ON public.project_evidence_references TO cliath_application;

COMMIT;
