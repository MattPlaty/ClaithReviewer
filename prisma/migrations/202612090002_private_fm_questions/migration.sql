BEGIN;

GRANT EXECUTE ON FUNCTION public.cliath_finding_reviewable(uuid) TO cliath_worker;

CREATE FUNCTION public.cliath_question_case_basis(target_project uuid, target_assessment uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT jsonb_build_object('reviewState', review.source_state, 'reportVersionId', report.id)
    FROM public.project_assessments AS assessment
    JOIN public.agent_tasks AS task ON task.id = assessment.task_id AND task.project_id = assessment.project_id
    CROSS JOIN LATERAL (SELECT public.cliath_report_source_state(assessment.id) AS source_state) AS review
    LEFT JOIN LATERAL (
        SELECT id, source_state FROM public.assessment_report_versions
        WHERE project_id = assessment.project_id AND assessment_id = assessment.id
        ORDER BY version DESC LIMIT 1
    ) AS report ON report.source_state = review.source_state
    WHERE assessment.id = target_assessment AND assessment.project_id = target_project AND task.state = 'succeeded'
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(task.input -> 'evidenceVersionIds') AS selected(id)
            WHERE NOT public.cliath_current_evidence_version(selected.id::uuid)
        )
        AND NOT EXISTS (
            SELECT 1 FROM public.assessment_findings AS finding
            JOIN public.assessment_citations AS citation ON citation.finding_id = finding.id
            JOIN public.retrieval_chunks AS chunk ON chunk.id = citation.chunk_id
            WHERE finding.assessment_id = assessment.id AND NOT public.cliath_current_evidence_version(chunk.evidence_version_id)
        );
$$;

-- Keep the existing worker out of the raw review and report tables. These
-- projections require a live lease for the exact assessment being questioned.
CREATE FUNCTION public.cliath_leased_question_assessment(target_task uuid, supplied_lease uuid)
RETURNS TABLE (project_id uuid, assessment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT task.project_id, (task.input ->> 'assessmentId')::uuid
    FROM public.assessment_task_runs AS run JOIN public.agent_tasks AS task ON task.id = run.task_id
    WHERE run.task_id = target_task AND run.lease_token = supplied_lease AND run.expires_at > clock_timestamp()
        AND task.consultant_id = public.cliath_actor_id() AND task.project_id = public.cliath_project_id()
        AND task.task_type = 'project_question' AND task.state = 'running' AND task.input ->> 'questionScope' = 'assessment';
$$;

CREATE FUNCTION public.cliath_question_worker_basis(target_task uuid, supplied_lease uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT public.cliath_question_case_basis(scope.project_id, scope.assessment_id)
    FROM public.cliath_leased_question_assessment(target_task, supplied_lease) AS scope;
$$;

CREATE FUNCTION public.cliath_question_source_reviews(target_task uuid, supplied_lease uuid)
RETURNS TABLE (finding_id uuid, review jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT finding.id, to_jsonb(latest)
    FROM public.cliath_leased_question_assessment(target_task, supplied_lease) AS scope
    JOIN public.assessment_findings AS finding ON finding.project_id = scope.project_id AND finding.assessment_id = scope.assessment_id
    JOIN LATERAL (
        SELECT revision, reviewer_name AS "reviewerName", to_char(review_date, 'YYYY-MM-DD') AS "reviewDate", decision, note
        FROM public.assessment_reviews WHERE finding_id = finding.id ORDER BY revision DESC LIMIT 1
    ) AS latest ON true;
$$;

CREATE FUNCTION public.cliath_question_source_report(target_task uuid, supplied_lease uuid)
RETURNS TABLE (id uuid, version integer, status text, sections jsonb, "documentControl" jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT latest.id, latest.version, latest.status, latest.sections, latest.document_control
    FROM public.cliath_leased_question_assessment(target_task, supplied_lease) AS scope
    JOIN public.assessment_report_versions AS latest ON latest.project_id = scope.project_id
        AND latest.assessment_id = scope.assessment_id AND latest.id =
            (public.cliath_question_case_basis(scope.project_id, scope.assessment_id) ->> 'reportVersionId')::uuid;
$$;

CREATE FUNCTION public.cliath_register_fm_question() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    question_scope text;
BEGIN
    IF NEW.task_type <> 'project_question' OR NOT (NEW.input ? 'questionScope') THEN
        RETURN NEW;
    END IF;

    question_scope := NEW.input ->> 'questionScope';
    IF NOT public.cliath_can_read_project(NEW.consultant_id, NEW.project_id)
        OR NOT COALESCE(length(btrim(NEW.input ->> 'question')) BETWEEN 4 AND 600, false)
        OR NOT COALESCE(question_scope IN ('library', 'assessment'), false)
        OR NEW.input - ARRAY['question', 'questionScope', 'assessmentId'] <> '{}'::jsonb
        OR (question_scope = 'library' AND NEW.input ? 'assessmentId') THEN
        RAISE EXCEPTION 'invalid_model_question';
    END IF;

    IF question_scope = 'assessment' AND public.cliath_question_case_basis(NEW.project_id, (NEW.input ->> 'assessmentId')::uuid) IS NULL THEN
        RAISE EXCEPTION 'question_case_unavailable';
    END IF;

    INSERT INTO public.assessment_task_runs (task_id, consultant_id, project_id)
    VALUES (NEW.id, NEW.consultant_id, NEW.project_id);
    RETURN NEW;
END;
$$;

CREATE TRIGGER register_fm_question AFTER INSERT ON public.agent_tasks
    FOR EACH ROW EXECUTE FUNCTION public.cliath_register_fm_question();

CREATE OR REPLACE FUNCTION public.cliath_close_assessment_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
    IF NEW.state IN ('succeeded', 'failed', 'cancelled') THEN
        UPDATE public.assessment_task_runs SET finished_at = clock_timestamp(), dispatch_claim_token = NULL
        WHERE task_id = NEW.id AND consultant_id = NEW.consultant_id AND project_id = NEW.project_id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE INDEX recent_project_fm_questions ON public.agent_tasks (consultant_id, project_id, created_at DESC)
    WHERE task_type = 'project_question' AND input ? 'questionScope';

REVOKE ALL ON FUNCTION public.cliath_question_case_basis(uuid, uuid), public.cliath_register_fm_question(),
    public.cliath_leased_question_assessment(uuid, uuid), public.cliath_question_worker_basis(uuid, uuid),
    public.cliath_question_source_reviews(uuid, uuid), public.cliath_question_source_report(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cliath_question_case_basis(uuid, uuid) TO cliath_application;
GRANT EXECUTE ON FUNCTION public.cliath_question_worker_basis(uuid, uuid), public.cliath_question_source_reviews(uuid, uuid),
    public.cliath_question_source_report(uuid, uuid) TO cliath_worker;

COMMIT;
