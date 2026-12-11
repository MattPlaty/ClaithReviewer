import {
  assessmentAudienceLabels, cliathGuideName, documentProfiles, maximumAssessmentSources,
} from "../domain/assessment-catalogue.ts";
import type { AssessmentAudience, AssessmentBrief } from "../domain/assessment-catalogue.ts";
import { ApplicationError } from "./application-error.ts";
import { requireIdentifier, requireText } from "./validation.ts";

export interface ProjectAssessmentInput {
  evidenceVersionIds: string[];
  assessment: AssessmentBrief;
}

function invalidAssessment(message: string): never {
  throw new ApplicationError(400, "assessment_request_invalid", message);
}

function assessmentText(value: unknown, field: string, limit: number) {
  const result = requireText(value, field, limit);
  if (!result.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(result)) {
    invalidAssessment(`${field} contains unsupported characters.`);
  }
  return result;
}

export function readAssessmentBrief(value: unknown): AssessmentBrief {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidAssessment("Enter the assessment details.");
  const brief = value as Record<string, unknown>;
  const mode = brief.mode;
  if (mode !== "baseline" && mode !== "targeted" && mode !== "discovery") invalidAssessment("Choose an assessment mode.");

  const allowedFields = ["mode", "title", "scope", "audience", "standards"];
  if (mode !== "baseline") allowedFields.push("profile", "purpose");
  if (Object.keys(brief).some((field) => !allowedFields.includes(field))) invalidAssessment("The assessment contains unsupported details.");
  if (typeof brief.audience !== "string" || !Object.hasOwn(assessmentAudienceLabels, brief.audience)) {
    invalidAssessment("Choose the intended audience.");
  }
  const common = {
    title: assessmentText(brief.title, "Assessment title", 200),
    scope: assessmentText(brief.scope, "Assessment scope", 8000),
    audience: brief.audience as AssessmentAudience,
  };

  const selected = brief.standards;
  if (!Array.isArray(selected)) invalidAssessment("Provide the assessment guide selection.");
  if (mode === "discovery") {
    if (selected.length) invalidAssessment("Leave the guide selection empty for evidence discovery.");
  } else if (selected.length !== 1 || selected[0] !== cliathGuideName) {
    invalidAssessment(`Select ${cliathGuideName} as the assessment guide.`);
  }

  if (mode === "baseline") return { ...common, mode, standards: [cliathGuideName] };

  const profile = documentProfiles.find((candidate) => candidate.id === brief.profile);
  if (!profile) invalidAssessment("Choose a document profile.");
  const purpose = assessmentText(brief.purpose, "Document purpose", 4000);
  if (mode === "targeted") return { ...common, mode, standards: [cliathGuideName], profile: profile.id, purpose };
  return { ...common, mode, standards: [], profile: profile.id, purpose };
}

export function readProjectAssessmentInput(brief: unknown, evidenceVersionIds: unknown): ProjectAssessmentInput {
  if (!Array.isArray(evidenceVersionIds) || evidenceVersionIds.length < 1 || evidenceVersionIds.length > maximumAssessmentSources) {
    invalidAssessment(`Select between 1 and ${maximumAssessmentSources} evidence files.`);
  }
  return {
    evidenceVersionIds: [...new Set(evidenceVersionIds.map(requireIdentifier))].sort(),
    assessment: readAssessmentBrief(brief),
  };
}
