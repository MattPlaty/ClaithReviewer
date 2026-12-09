import { assessmentStandards } from "../domain/assessment-catalogue.ts";
import type { AssessmentBrief } from "../domain/assessment-catalogue.ts";
import { documentReadability, evidenceRoles, evidenceStatuses, reviewPriorities } from "../domain/assessment-review.ts";
import type { AssessmentDocument, AssessmentFindingDetails } from "../domain/assessment-review.ts";
import { resolveFinding } from "../domain/finding-rules.ts";
import type { ConditionInput, FindingOutcome, FindingResult } from "../domain/finding-rules.ts";
import { isStorageCompatibleText } from "./validation.ts";

export interface AssessmentSource {
  evidenceVersionId: string;
  title: string;
  sha256: string;
  extracts: { id: string; anchor: string; text: string }[];
}

export interface PinnedRequirement {
  id: string;
  title: string;
  ruleText: string;
  requiredOutcomes: unknown;
  conditions: { id: string; kind: ConditionInput["kind"]; definition: string }[];
}

interface CheckedFinding {
  title: string;
  criterionReference: string;
  interpretation: string;
  action: string;
  outcome: FindingOutcome;
  reviewDetails: AssessmentFindingDetails;
  chunkIds: string[];
}

export interface CheckedAssessment {
  summary: string;
  documents: AssessmentDocument[];
  limitations: string[];
  findings: CheckedFinding[];
}

export class InvalidAssessmentResult extends Error {
  constructor() {
    super("The assessment agent returned an invalid or unsupported result.");
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InvalidAssessmentResult();
  return value as Record<string, unknown>;
}

function text(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || !isStorageCompatibleText(value)) {
    throw new InvalidAssessmentResult();
  }
  return value.trim();
}

function array(value: unknown, minLength: number, maxLength: number): unknown[] {
  if (!Array.isArray(value) || value.length < minLength || value.length > maxLength) throw new InvalidAssessmentResult();
  return value;
}

function choice<Value extends string>(value: unknown, choices: readonly Value[]): Value {
  const matchingChoice = choices.find((candidate) => candidate === value);
  if (!matchingChoice) throw new InvalidAssessmentResult();
  return matchingChoice;
}

function flag(value: unknown) {
  if (typeof value !== "boolean") throw new InvalidAssessmentResult();
  return value;
}

function resolveAssessmentFinding(value: unknown, requirement: PinnedRequirement): FindingResult {
  const proposal = object(value);
  const possibleOutcomes = ["demonstrated", "partly demonstrated", "not demonstrated", "unknown"] as const;
  const possibleApplicability = ["applicable", "not applicable", "pending"] as const;
  const conditions = array(proposal.conditions, requirement.conditions.length, requirement.conditions.length);
  const suppliedIds = new Set<string>();
  const checkedConditions = conditions.map((rawCondition): ConditionInput => {
    const condition = object(rawCondition);
    const id = text(condition.id, 100);
    const definition = requirement.conditions.find((candidate) => candidate.id === id);
    if (!definition || suppliedIds.has(id)) throw new InvalidAssessmentResult();
    suppliedIds.add(id);
    return {
      kind: definition.kind,
      applicability: choice(condition.applicability, possibleApplicability),
      materiality: choice(condition.materiality, ["material", "not material", "pending"]),
      outcome: choice(condition.outcome, ["satisfied", "partly supported", "breached", "unknown"]),
    };
  });
  return resolveFinding({
    applicability: choice(proposal.applicability, possibleApplicability), exclusionReviewed: false,
    localOutcome: choice(proposal.localOutcome, possibleOutcomes),
    proposedIntegratedOutcome: choice(proposal.proposedIntegratedOutcome, possibleOutcomes),
    requiredOutcomeUnmet: flag(proposal.requiredOutcomeUnmet), materialUnknown: flag(proposal.materialUnknown),
    unresolvedContradiction: flag(proposal.unresolvedContradiction), conditions: checkedConditions,
  });
}

/** Models may use only the excerpts and framework release supplied for this task. */
export function checkAssessmentDraft(value: unknown, brief: AssessmentBrief, sources: AssessmentSource[],
  requirements: PinnedRequirement[]): CheckedAssessment {
  const draft = object(value);
  if (draft.schemaVersion !== 2 || draft.mode !== brief.mode) throw new InvalidAssessmentResult();
  const documentsById = new Map<string, AssessmentDocument>();
  const sourceById = new Map(sources.map((item) => [item.evidenceVersionId, item]));

  for (const rawDocument of array(draft.documents, sources.length, sources.length)) {
    const document = object(rawDocument);
    const id = text(document.evidenceVersionId, 36);
    const source = sourceById.get(id);
    if (!source || document.sha256 !== source.sha256 || documentsById.has(id)) throw new InvalidAssessmentResult();
    const readability = choice(document.readability, documentReadability);
    const limitations = array(document.limitations, readability === "readable" ? 0 : 1, 12).map((item) => text(item, 1000));
    documentsById.set(id, { evidenceVersionId: id, title: source.title, sha256: source.sha256, readability, limitations,
      documentType: text(document.documentType, 200), controlStatus: text(document.controlStatus, 200) });
  }

  const coveredSources = new Set<string>();
  const lenses = brief.mode === "discovery" ? assessmentStandards : brief.standards;
  const findings = array(draft.findings, 1, 100).map((rawFinding): CheckedFinding => {
    const finding = object(rawFinding);
    const standard = choice(finding.standard, lenses);
    const criterionReference = text(finding.criterionReference, 500);
    const criterionBasis = choice(finding.criterionBasis, ["review-theme", "framework"]);
    const evidenceStatus = choice(finding.evidenceStatus, evidenceStatuses);
    const evidenceRole = choice(finding.evidenceRole, evidenceRoles);
    if (evidenceRole === "missing" && (evidenceStatus === "supports" || evidenceStatus === "partial")) {
      throw new InvalidAssessmentResult();
    }

    const chunkIds = new Set<string>();
    for (const rawCitation of array(finding.citations, 1, 25)) {
      const citation = object(rawCitation);
      const evidenceVersionId = text(citation.evidenceVersionId, 36);
      const anchor = text(citation.sourceAnchor, 100);
      const document = documentsById.get(evidenceVersionId);
      const chunk = sourceById.get(evidenceVersionId)?.extracts.find((source) => source.anchor === anchor);
      if (!document || !chunk || chunkIds.has(chunk.id) ||
          (document.readability === "unreadable" && (evidenceStatus === "supports" || evidenceStatus === "partial"))) {
        throw new InvalidAssessmentResult();
      }
      coveredSources.add(evidenceVersionId);
      chunkIds.add(chunk.id);
    }

    const requirement = requirements.find((item) => item.id === criterionReference);
    if (criterionBasis === "framework" && !requirement) throw new InvalidAssessmentResult();
    const result = brief.mode === "baseline" && criterionBasis === "framework" && requirement
      ? resolveAssessmentFinding(finding.proposal, requirement)
      : undefined;
    const frameworkResult = result && {
      applicability: result.applicability,
      localOutcome: result.localOutcome,
      integratedOutcome: result.integratedOutcome,
    };

    return {
      title: text(finding.title, 200), criterionReference, interpretation: text(finding.interpretation, 8000),
      action: text(finding.action, 8000), outcome: result?.integratedOutcome ?? "unknown", chunkIds: [...chunkIds],
      reviewDetails: {
        standard, criterionBasis, candidate: brief.mode === "discovery", evidenceRole, evidenceStatus,
        applicability: text(finding.applicability, 2000), verification: text(finding.verification, 2000),
        evidenceLimitations: array(finding.evidenceLimitations, brief.mode === "discovery" ? 1 : 0, 12).map((item) => text(item, 1000)),
        suggestedPriority: finding.suggestedPriority === undefined ? undefined : choice(finding.suggestedPriority, reviewPriorities),
        frameworkResult,
      },
    };
  });

  if (brief.mode !== "baseline" && coveredSources.size !== sources.length) throw new InvalidAssessmentResult();
  return { summary: text(draft.summary, 8000), documents: [...documentsById.values()], findings,
    limitations: array(draft.limitations, 0, 50).map((item) => text(item, 1000)) };
}
