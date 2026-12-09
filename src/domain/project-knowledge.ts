import type { AssessmentReviewDecision } from "./assessment-review.ts";
import type { FmStandardGuide } from "./fm-library.ts";
import type { FmGuidanceAnswer } from "./fm-guidance.ts";

export const maximumKnowledgeQueryLength = 600;

export function assessmentFindingReference(position: number): string {
  return `F-${String(position + 1).padStart(3, "0")}`;
}

export interface KnowledgeLink {
  label: string;
  href: string;
}

export interface FrameworkKnowledgeRequirement {
  id: string;
  title: string;
  ruleText: string;
  evidence: string | null;
  conditions: { id: string; relatedRequirementId: string; definition: string }[];
}

export interface LibraryKnowledge {
  scope: "library";
  guidance: FmGuidanceAnswer | null;
  standards: FmStandardGuide[];
  framework: { name: string; version: string } | null;
  requirements: FrameworkKnowledgeRequirement[];
}

export interface KnowledgeFinding {
  id: string;
  reference: string;
  criterionReference: string;
  standard: string | null;
  title: string;
  candidate: boolean;
  evidenceCurrent: boolean;
  href: string;
  review: { name: string; date: string; decision: AssessmentReviewDecision } | null;
  sources: KnowledgeLink[];
}

export interface KnowledgeMatch {
  id: string;
  kind: "overview" | "finding" | "report" | "evidence";
  title: string;
  excerpt: string;
  href: string;
  metadata?: string;
  sources?: KnowledgeLink[];
}

export interface AssessmentKnowledge {
  scope: "assessment";
  guidance: FmGuidanceAnswer | null;
  assessment: { title: string; href: string; standards: string[] };
  findings: KnowledgeFinding[];
  report: KnowledgeLink | null;
  matches: KnowledgeMatch[];
}

export type ProjectKnowledge = LibraryKnowledge | AssessmentKnowledge;
