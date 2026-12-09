import {
  assessmentAudienceLabels, assessmentStandards, baselineStandards, documentProfiles, maximumAssessmentSources,
} from "../domain/assessment-catalogue.ts";
import type { AssessmentAudience, AssessmentBrief, AssessmentStandard } from "../domain/assessment-catalogue.ts";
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

  const availableStandards: readonly AssessmentStandard[] = mode === "baseline" ? baselineStandards : assessmentStandards;
  const selected = brief.standards;
  if (!Array.isArray(selected) || selected.length > availableStandards.length ||
      selected.some((standard) => !availableStandards.includes(standard))) invalidAssessment("Choose the supported standards for this mode.");
  const standards = availableStandards.filter((standard) => selected.includes(standard));

  if (mode === "baseline") {
    if (!standards.includes("ISO 41001")) invalidAssessment("Include ISO 41001 in the baseline assessment.");
    return { ...common, mode, standards };
  }

  const profile = documentProfiles.find((candidate) => candidate.id === brief.profile);
  if (!profile) invalidAssessment("Choose a document profile.");
  const purpose = assessmentText(brief.purpose, "Document purpose", 4000);
  if (mode === "targeted") {
    if (!standards.length) invalidAssessment("Select at least one target standard.");
    return { ...common, mode, standards, profile: profile.id, purpose };
  }
  if (standards.length) invalidAssessment("Evidence discovery considers candidate uses across the available standards.");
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
