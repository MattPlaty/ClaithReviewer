import { assessmentReviewDecisions, reviewPriorities } from "../domain/assessment-review.ts";
import type {
  AssessmentDetail, AssessmentFinding, AssessmentRequestSummary, AssessmentReview, ReviewPriority, SavedAssessmentSummary,
} from "../domain/assessment-review.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError, unavailableResource } from "./application-error.ts";
import type { Database, Queryable } from "./database.ts";
import { readProject } from "./project-service.ts";
import type { QuestionLease } from "./project-questions.ts";
import { isCalendarDate, requireIdentifier, requireText } from "./validation.ts";

export async function listProjectAssessments(database: Database, identity: VerifiedIdentity, projectIdentifier: string) {
  const projectId = requireIdentifier(projectIdentifier);

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);

    const requests = await transaction.query<AssessmentRequestSummary>(
      `SELECT task.id, task.input -> 'assessment' ->> 'title' AS title,
         task.input -> 'assessment' ->> 'mode' AS mode, task.state, to_json(task.created_at) AS "createdAt"
       FROM agent_tasks AS task WHERE task.project_id = $1 AND task.task_type = 'evidence_review'
         AND task.input ? 'assessment' AND task.state <> 'succeeded'
       ORDER BY task.created_at DESC, task.id DESC LIMIT 100`,
      [projectId],
    );
    // Read saved results last so a request completing between queries cannot disappear from both lists.
    const assessments = await transaction.query<SavedAssessmentSummary>(
      `SELECT assessment.id, assessment.task_id AS "taskId", assessment.title,
         to_json(assessment.created_at) AS "createdAt", task.input -> 'assessment' ->> 'mode' AS mode
       FROM project_assessments AS assessment JOIN agent_tasks AS task ON task.id = assessment.task_id
       WHERE assessment.project_id = $1 AND task.state = 'succeeded'
       ORDER BY assessment.created_at DESC, assessment.id DESC`,
      [projectId],
    );
    const completedTaskIds = new Set(assessments.rows.map((assessment) => assessment.taskId));
    return { assessments: assessments.rows, requests: requests.rows.filter((task) => !completedTaskIds.has(task.id)) };
  }, projectId);
}

export async function readProjectAssessment(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, assessmentIdentifier: string): Promise<AssessmentDetail> {
  const projectId = requireIdentifier(projectIdentifier);
  const assessmentId = requireIdentifier(assessmentIdentifier);

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    return readAssessmentResult(transaction, projectId, assessmentId);
  }, projectId);
}

/** Use only inside an authorised project transaction. */
export async function readAssessmentResult(transaction: Queryable, projectId: string,
  assessmentId: string, questionLease?: QuestionLease): Promise<AssessmentDetail> {
  const summaries = await transaction.query<Omit<AssessmentDetail, "findings">>(
    `SELECT assessment.id, assessment.title, to_json(assessment.created_at) AS "createdAt",
       task.input -> 'assessment' ->> 'mode' AS mode, task.input -> 'assessment' AS brief,
       assessment.summary, assessment.documents, assessment.limitations,
       assessment.official_use_eligible AS "officialUseEligible"
     FROM project_assessments AS assessment JOIN agent_tasks AS task ON task.id = assessment.task_id
     WHERE assessment.project_id = $1 AND assessment.id = $2 AND task.state = 'succeeded'`,
    [projectId, assessmentId],
  );
  const summary = summaries.rows[0] ?? unavailableResource();

  const reviewJoin = questionLease
    ? "LEFT JOIN cliath_question_source_reviews($3, $4) AS latest_review ON latest_review.finding_id = finding.id"
    : `LEFT JOIN LATERAL (
       SELECT revision, reviewer_name AS "reviewerName", to_char(review_date, 'YYYY-MM-DD') AS "reviewDate", decision, note, priority
       FROM assessment_reviews WHERE finding_id = finding.id
       ORDER BY revision DESC LIMIT 1
     ) AS latest_review ON true`;

  const findings = await transaction.query<AssessmentFinding>(
    `SELECT finding.id, finding.title, finding.criterion_reference AS "criterionReference",
       finding.outcome, finding.interpretation, finding.action, finding.review_details AS "reviewDetails",
       cliath_finding_reviewable(finding.id) AS "evidenceCurrent",
       COALESCE(sources.citations, '[]'::jsonb) AS citations,
       ${questionLease ? "latest_review.review" : "to_json(latest_review)"} AS review
     FROM assessment_findings AS finding
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(jsonb_build_object(
           'chunkId', chunk.id, 'evidenceVersionId', evidence.id, 'sourceAnchor', chunk.source_anchor,
           'title', CASE WHEN source_current.allowed THEN evidence.title END,
           'excerpt', CASE WHEN source_current.allowed THEN left(chunk.content, 12000) END
         ) ORDER BY evidence.id, chunk.source_anchor, chunk.id) AS citations
       FROM assessment_citations AS citation
       JOIN retrieval_chunks AS chunk ON chunk.id = citation.chunk_id
       JOIN evidence_versions AS evidence ON evidence.id = chunk.evidence_version_id
       CROSS JOIN LATERAL (SELECT cliath_current_evidence_version(evidence.id) AS allowed) AS source_current
       WHERE citation.finding_id = finding.id
     ) AS sources ON true
     ${reviewJoin}
     WHERE finding.project_id = $1 AND finding.assessment_id = $2
     ORDER BY finding.position`,
    questionLease ? [projectId, assessmentId, questionLease.taskId, questionLease.leaseToken] : [projectId, assessmentId],
  );
  return { ...summary, findings: findings.rows };
}

function requireReviewDate(input: unknown): string {
  const date = requireText(input, "Review date", 10);
  if (!isCalendarDate(date)) {
    throw new ApplicationError(400, "invalid_review_date", "Enter a valid review date.");
  }
  return date;
}

export async function saveAssessmentReview(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, assessmentIdentifier: string, findingIdentifier: string,
  input: { decision: unknown; note?: unknown; reviewDate: unknown; previousRevision: unknown; priority?: unknown }) {
  const projectId = requireIdentifier(projectIdentifier);
  const assessmentId = requireIdentifier(assessmentIdentifier);
  const findingId = requireIdentifier(findingIdentifier);
  const decision = assessmentReviewDecisions.find((choice) => choice === input.decision);
  if (!decision) throw new ApplicationError(400, "invalid_review_decision", "Choose a review decision.");
  const date = requireReviewDate(input.reviewDate);
  const note = requireText(input.note ?? "", decision === "accepted-with-amendment" ? "Replacement wording" : "Review note",
    8000, decision === "accepted");
  const previousRevision = input.previousRevision;
  if (typeof previousRevision !== "number" || !Number.isSafeInteger(previousRevision) ||
    previousRevision < 0 || previousRevision >= 2147483647) {
    throw new ApplicationError(400, "invalid_review_revision", "Reload the finding before saving a decision.");
  }
  const selectedPriority = reviewPriorities.find((priority) => priority === input.priority);
  if (!selectedPriority && input.priority !== undefined && input.priority !== null) {
    throw new ApplicationError(400, "invalid_review_priority", "Choose high, medium or low priority.");
  }

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);

    // Keep the project open until its new decision commits.
    const openProject = await transaction.query<{ id: string }>(
      "SELECT id FROM projects WHERE id = $1 AND state = 'open' FOR SHARE",
      [projectId],
    );
    if (!openProject.rows[0]) {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before recording a review.");
    }

    const findings = await transaction.query<{ evidenceCurrent: boolean; suggestedPriority: string | null; previousPriority: ReviewPriority | null }>(
      `SELECT cliath_finding_reviewable(finding.id) AS "evidenceCurrent",
         finding.review_details ->> 'suggestedPriority' AS "suggestedPriority",
         previous_review.priority AS "previousPriority"
       FROM assessment_findings AS finding
       JOIN project_assessments AS assessment ON assessment.id = finding.assessment_id
       JOIN agent_tasks AS task ON task.id = assessment.task_id
       LEFT JOIN assessment_reviews AS previous_review ON previous_review.finding_id = finding.id AND previous_review.revision = $4
       WHERE finding.project_id = $1 AND finding.assessment_id = $2 AND finding.id = $3
         AND task.state = 'succeeded'`,
      [projectId, assessmentId, findingId, previousRevision],
    );
    const finding = findings.rows[0] ?? unavailableResource();
    if (!finding.evidenceCurrent) {
      throw new ApplicationError(409, "assessment_evidence_stale", "Start a new assessment with the current evidence.");
    }
    let priority = input.priority === undefined ? finding.previousPriority : selectedPriority ?? null;
    if (decision === "rejected") priority = null;
    if (decision !== "rejected" && finding.suggestedPriority && !priority) {
      throw new ApplicationError(400, "review_priority_required", "Confirm the suggested priority or choose a different one.");
    }

    // Unique finding/revision prevents two submissions from replacing the same decision.
    const reviews = await transaction.query<AssessmentReview>(
      `INSERT INTO assessment_reviews (finding_id, revision, consultant_id, project_id, reviewer_name,
         review_date, decision, note, priority)
       SELECT finding.id, $2::integer + 1, finding.consultant_id, finding.project_id,
         reviewer.display_name, $3::date, $4, $5, $6
       FROM assessment_findings AS finding JOIN user_accounts AS reviewer ON reviewer.id = finding.consultant_id
       WHERE finding.id = $1 AND cliath_finding_reviewable(finding.id)
         AND $2::integer = COALESCE((
           SELECT max(revision) FROM assessment_reviews WHERE finding_id = finding.id
         ), 0)
       ON CONFLICT (finding_id, revision) DO NOTHING
       RETURNING revision, reviewer_name AS "reviewerName", to_char(review_date, 'YYYY-MM-DD') AS "reviewDate", decision, note, priority`,
      [findingId, previousRevision, date, decision, note, priority],
    );
    const savedReview = reviews.rows[0];
    if (!savedReview) {
      throw new ApplicationError(409, "stale_assessment_review", "The finding or its evidence changed. Reload before saving.");
    }
    return savedReview;
  }, projectId);
}
