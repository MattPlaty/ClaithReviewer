import type { FindingOutcome, FindingResult } from "./finding-rules.ts";
import type { AssessmentBrief, AssessmentMode } from "./assessment-catalogue.ts";

export const assessmentReviewDecisions = ["accepted", "accepted-with-amendment", "rejected"] as const;
export type AssessmentReviewDecision = (typeof assessmentReviewDecisions)[number];
export const assessmentReviewLabels: Record<AssessmentReviewDecision, string> = {
  accepted: "Accepted",
  "accepted-with-amendment": "Accepted with amendment",
  rejected: "Rejected",
};
export const candidateReviewLabels: Record<AssessmentReviewDecision, string> = {
  accepted: "Retain as candidate",
  "accepted-with-amendment": "Retain with amendment",
  rejected: "Dismiss candidate",
};
export const reviewPriorities = ["high", "medium", "low"] as const;
export type ReviewPriority = (typeof reviewPriorities)[number];
export const reviewPriorityLabels: Record<ReviewPriority, string> = { high: "High", medium: "Medium", low: "Low" };

export interface AssessmentSummary {
  id: string;
  title: string;
  createdAt: string;
  mode: AssessmentMode | null;
}

export interface SavedAssessmentSummary extends AssessmentSummary {
  taskId: string;
}

export interface AssessmentRequestSummary {
  id: string;
  title: string;
  mode: AssessmentMode;
  state: "pending_dispatch" | "queued" | "running" | "failed" | "cancelled";
  createdAt: string;
}

export interface ProjectAssessmentActivity {
  assessments: SavedAssessmentSummary[];
  requests: AssessmentRequestSummary[];
  intakeEnabled: boolean;
}

export interface AssessmentCitation {
  chunkId: string;
  evidenceVersionId: string;
  sourceAnchor: string;
  title: string | null;
  excerpt: string | null;
}

export interface AssessmentReview {
  revision: number;
  reviewerName: string;
  reviewDate: string;
  decision: AssessmentReviewDecision;
  note: string;
  priority?: ReviewPriority | null;
}

export interface AssessmentFinding {
  id: string;
  title: string;
  criterionReference: string;
  outcome: FindingOutcome;
  interpretation: string;
  action: string;
  evidenceCurrent: boolean;
  citations: AssessmentCitation[];
  review: AssessmentReview | null;
  reviewDetails: AssessmentFindingDetails | null;
}

export const evidenceRoles = ["design", "implementation", "effectiveness", "context", "missing"] as const;
export const evidenceStatuses = ["supports", "partial", "does-not-demonstrate", "needs-review", "not-applicable"] as const;
export const documentReadability = ["readable", "partial", "unreadable"] as const;

export interface AssessmentFindingDetails {
  // Historical findings retain the assessment lens recorded at the time.
  standard: string;
  criterionBasis: "review-theme" | "framework";
  candidate: boolean;
  evidenceRole: typeof evidenceRoles[number];
  evidenceStatus: typeof evidenceStatuses[number];
  applicability: string;
  verification: string;
  evidenceLimitations: string[];
  suggestedPriority?: ReviewPriority;
  frameworkResult?: Pick<FindingResult, "applicability" | "localOutcome" | "integratedOutcome">;
}

export interface AssessmentDocument {
  evidenceVersionId: string;
  title: string;
  sha256: string;
  documentType: string;
  controlStatus: string;
  readability: typeof documentReadability[number];
  limitations: string[];
}

export interface AssessmentDetail extends AssessmentSummary {
  officialUseEligible: boolean;
  brief: AssessmentBrief<string> | null;
  summary: string | null;
  documents: AssessmentDocument[];
  limitations: string[];
  findings: AssessmentFinding[];
}
