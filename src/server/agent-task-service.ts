import { randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import { readProject } from "./project-service.ts";
import { readProjectAssessmentInput } from "./assessment-intake.ts";
import { readQuestionInput } from "./question-input.ts";
import { requireIdentifier, requireText } from "./validation.ts";

export interface TaskReservation {
  tokens: string;
  costGbp: string;
}

interface TaskRequest {
  taskType: unknown;
  question?: unknown;
  evidenceVersionIds?: unknown;
  assessment?: unknown;
  questionScope?: unknown;
  assessmentId?: unknown;
}

interface TaskRecord {
  id: string;
  state: string;
  taskType: string;
  createdAt: Date;
}

function prepareTaskInput(request: TaskRequest) {
  if (request.taskType === "project_question") {
    if (request.evidenceVersionIds !== undefined || request.assessment !== undefined) {
      throw new ApplicationError(400, "invalid_task", "A project question cannot redefine an evidence-review task.");
    }

    return request.questionScope !== undefined ? readQuestionInput(request.question, request.questionScope, request.assessmentId)
      : { question: requireText(request.question, "Question", 8000) };
  }

  if (request.taskType === "evidence_review" && request.assessment !== undefined && request.question === undefined) {
    return readProjectAssessmentInput(request.assessment, request.evidenceVersionIds);
  }

  if (request.taskType !== "evidence_review" || !Array.isArray(request.evidenceVersionIds) ||
      request.evidenceVersionIds.length === 0 || request.evidenceVersionIds.length > 500 ||
      request.question !== undefined || request.assessment !== undefined) {
    throw new ApplicationError(400, "invalid_task", "Select evidence or enter a project question.");
  }

  const evidenceVersionIds = [...new Set(request.evidenceVersionIds.map(requireIdentifier))].sort();
  return { evidenceVersionIds };
}

function validateReservation(reservation: TaskReservation): void {
  if (!/^[1-9]\d{0,17}$/.test(reservation.tokens) ||
      !/^\d{1,12}(?:\.\d{1,6})?$/.test(reservation.costGbp) ||
      Number(reservation.costGbp) <= 0) {
    throw new ApplicationError(503, "task_policy_unavailable", "Task processing is not configured.");
  }
}

function configuredReservation(enabled: string | undefined, tokens?: string, costGbp?: string): TaskReservation | undefined {
  if (enabled !== "true") return undefined;
  const reservation = { tokens: tokens ?? "", costGbp: costGbp ?? "" };
  try {
    validateReservation(reservation);
    return reservation;
  } catch {
    return undefined;
  }
}

export function configuredAssessmentReservation(environment: NodeJS.ProcessEnv) {
  return configuredReservation(environment.CLIATH_ASSESSMENTS_ENABLED, environment.CLIATH_ASSESSMENT_TOKENS, environment.CLIATH_ASSESSMENT_COST_GBP);
}

export function configuredQuestionReservation(environment: NodeJS.ProcessEnv) {
  return configuredReservation(environment.CLIATH_QUESTIONS_ENABLED, environment.CLIATH_QUESTION_TOKENS, environment.CLIATH_QUESTION_COST_GBP);
}

/**
 * This persists a pending-dispatch request and reservation. It does not claim
 * that a worker ran, a model replied or an assessment succeeded.
 */
export async function createAgentTask(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
  idempotencyIdentifier: string,
  request: TaskRequest,
  reservation: TaskReservation,
) {
  const projectId = requireIdentifier(projectIdentifier);
  const idempotencyKey = requireIdentifier(idempotencyIdentifier);
  const taskInput = JSON.stringify(prepareTaskInput(request));
  const privateQuestion = request.taskType === "project_question" && request.questionScope !== undefined;
  validateReservation(reservation);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    const project = await readProject(databaseTransaction, projectId);

    async function findReplay() {
      const previousTask = await databaseTransaction.query<TaskRecord & { matches: boolean }>(
        `SELECT id, state, task_type AS "taskType", created_at AS "createdAt",
           (task_type = $3 AND input = $4::jsonb) AS matches
         FROM agent_tasks WHERE project_id = $1 AND idempotency_key = $2`,
        [projectId, idempotencyKey, String(request.taskType), taskInput],
      );
      const prior = previousTask.rows[0];
      if (!prior) return null;
      if (!prior.matches) {
        throw new ApplicationError(409, "idempotency_conflict", "This request identifier already belongs to different work.");
      }
      const { matches: _matches, ...task } = prior;
      return { ...task, created: false };
    }

    const replay = await findReplay();
    if (replay) return replay;

    if (project.state !== "open") {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before assigning work.");
    }

    const taskId = randomUUID();
    let insertedTask;
    try {
      if (request.assessment !== undefined || privateQuestion) {
        // Evidence replacement and project closure use an exclusive lock on this same row.
        const locked = await databaseTransaction.query<{ id: string }>(
          `SELECT id FROM projects WHERE id = $1 AND state = 'open' ${privateQuestion ? "FOR UPDATE" : "FOR SHARE"}`, [projectId],
        );
        if (!locked.rows[0]) throw new ApplicationError(409, "project_not_open", "Reopen the project before assigning work.");
      }
      if (privateQuestion) {
        // Preserve the original question rate limit and serialize it with this project's submissions.
        const existing = await findReplay();
        if (existing) return existing;
        const recent = await databaseTransaction.query<{ count: number }>(
          `SELECT count(*)::integer AS count FROM agent_tasks WHERE project_id = $1
           AND task_type = 'project_question' AND input ? 'questionScope'
           AND created_at >= CURRENT_TIMESTAMP - interval '10 minutes'`, [projectId],
        );
        if (recent.rows[0].count >= 6) {
          throw new ApplicationError(429, "question_limit_reached", "This project can submit six agent questions in ten minutes. Try again shortly.");
        }
      }
      insertedTask = await databaseTransaction.query<TaskRecord>(
        `INSERT INTO agent_tasks (
         id, consultant_id, client_workspace_id, project_id, project_agent_id,
         idempotency_key, task_type, input
       ) SELECT $1, agent.consultant_id, agent.client_workspace_id, agent.project_id,
           agent.id, $3, $4, $5::jsonb
         FROM project_agents AS agent WHERE agent.project_id = $2
       ON CONFLICT (consultant_id, project_id, idempotency_key) DO NOTHING
       RETURNING id, state, task_type AS "taskType", created_at AS "createdAt"`,
        [taskId, projectId, idempotencyKey, String(request.taskType), taskInput],
      );
    } catch (error) {
      if (privateQuestion && error instanceof Error && error.message === "question_case_unavailable") {
        throw new ApplicationError(409, "question_case_unavailable", "The selected assessment or its original evidence is unavailable. Open the assessment to check its sources.");
      }
      if (request.assessment !== undefined && error instanceof Error && error.message === "Selected evidence is unavailable") {
        throw new ApplicationError(409, "assessment_evidence_unavailable", "A selected file is no longer ready. Refresh the evidence list.");
      }
      throw error;
    }

    if (!insertedTask.rows[0]) {
      const conflictReplay = await findReplay();
      if (conflictReplay) return conflictReplay;
      throw new ApplicationError(409, "assessment_assignment_unavailable", "The project has no available agent assignment.");
    }

    await databaseTransaction.query(
      `INSERT INTO usage_events (
         id, consultant_id, project_id, task_id, event_key, kind, tokens, cost_gbp
       ) VALUES ($1, $2, $3, $4, 'reservation', 'reserved', $5, $6)`,
      [randomUUID(), account.accountId, projectId, taskId, reservation.tokens, reservation.costGbp],
    );

    return { ...insertedTask.rows[0], created: true };
  }, projectId);
}

export async function listAgentTasks(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
) {
  const projectId = requireIdentifier(projectIdentifier);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    await readProject(databaseTransaction, projectId);

    const tasks = await databaseTransaction.query<TaskRecord>(
      `SELECT id, state, task_type AS "taskType", created_at AS "createdAt"
       FROM agent_tasks WHERE project_id = $1 ORDER BY created_at DESC, id LIMIT 100`,
      [projectId],
    );

    return tasks.rows;
  }, projectId);
}
