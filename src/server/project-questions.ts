import type { ProjectQuestionDetail, ProjectQuestionScope, ProjectQuestionSummary } from "../domain/project-questions.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { unavailableResource } from "./application-error.ts";
import type { Database, Queryable } from "./database.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier } from "./validation.ts";

const questionProjection = `id, input ->> 'question' AS question, state, to_json(created_at) AS "createdAt"`;

export interface QuestionLease {
  taskId: string;
  leaseToken: string;
}

export async function readQuestionCaseBasis(transaction: Queryable, scope: ProjectQuestionScope, lease: QuestionLease) {
  if (scope.questionScope === "library") return "library";
  const result = await transaction.query<{ basis: string | null }>(
    "SELECT cliath_question_worker_basis($1, $2)::text AS basis", [lease.taskId, lease.leaseToken],
  );
  return result.rows[0].basis;
}

export async function listProjectQuestions(database: Database, identity: VerifiedIdentity, projectIdentifier: string,
  scope: ProjectQuestionScope) {
  const projectId = requireIdentifier(projectIdentifier);
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);
    const questions = await transaction.query<ProjectQuestionSummary>(
      `SELECT ${questionProjection} FROM agent_tasks
       WHERE project_id = $1 AND task_type = 'project_question' AND input ? 'questionScope'
           AND input ->> 'questionScope' = $2 AND input ->> 'assessmentId' IS NOT DISTINCT FROM $3::text
       ORDER BY created_at DESC, id DESC LIMIT 12`,
      [projectId, scope.questionScope, scope.questionScope === "assessment" ? scope.assessmentId : null],
    );
    return questions.rows;
  }, projectId);
}

export async function getProjectQuestion(database: Database, identity: VerifiedIdentity, projectIdentifier: string,
  questionIdentifier: string): Promise<ProjectQuestionDetail> {
  const projectId = requireIdentifier(projectIdentifier);
  const questionId = requireIdentifier(questionIdentifier);
  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    await readProject(transaction, projectId);

    const question = (await transaction.query<ProjectQuestionDetail>(
      `WITH question AS (
           SELECT task.*, CASE WHEN input ->> 'questionScope' = 'assessment' AND state = 'succeeded'
               THEN cliath_question_case_basis(project_id, (input ->> 'assessmentId')::uuid)::text
               ELSE 'library' END AS current_basis
           FROM agent_tasks AS task WHERE project_id = $1 AND id = $2
               AND task_type = 'project_question' AND input ? 'questionScope'
       )
       SELECT ${questionProjection},
           CASE WHEN state = 'succeeded' AND current_basis = checkpoint ->> 'caseBasis' THEN checkpoint -> 'answer' END AS answer,
           (state = 'cancelled' AND COALESCE(checkpoint ->> 'reason' = 'question_sources_changed', false))
               OR (state = 'succeeded' AND current_basis IS DISTINCT FROM checkpoint ->> 'caseBasis') AS "sourcesChanged"
       FROM question`, [projectId, questionId],
    )).rows[0];
    return question ?? unavailableResource();
  }, projectId);
}
