import { maximumKnowledgeQueryLength } from "../domain/project-knowledge.ts";
import type { ProjectQuestionScope } from "../domain/project-questions.ts";
import { ApplicationError } from "./application-error.ts";
import { requireIdentifier, requireText } from "./validation.ts";

export function readQuestionScope(scope: unknown, assessmentId?: unknown): ProjectQuestionScope {
  if (scope === "assessment") return { questionScope: scope, assessmentId: requireIdentifier(assessmentId) };
  if (scope === "library" && assessmentId === undefined) return { questionScope: scope };
  throw new ApplicationError(400, "invalid_question_scope", "Choose the standards library or one completed assessment.");
}

export function readQuestionInput(question: unknown, scope: unknown, assessmentId?: unknown) {
  const text = requireText(question, "Question", maximumKnowledgeQueryLength);
  if (text.length < 4) throw new ApplicationError(400, "question_too_short", "Enter the question you want to ask.");
  return { question: text, ...readQuestionScope(scope, assessmentId) };
}
