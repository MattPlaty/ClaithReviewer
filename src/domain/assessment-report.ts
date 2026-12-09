export const reportFieldLabels = {
  reference: "Report reference",
  organisation: "Client or organisation",
  preparedBy: "Compiled by",
  reviewedBy: "Report reviewer",
  reviewDate: "Review date",
  reportDate: "Report date",
  approvedBy: "Approved by",
  qaBy: "Quality checked by",
  objective: "Objective",
  scope: "Scope",
} as const;

export type ReportField = keyof typeof reportFieldLabels;
export type ReportDocumentControl = Record<ReportField, string>;
export const reportFields = Object.keys(reportFieldLabels) as ReportField[];
export const reportFileFormats = ["pdf", "html", "md", "json"] as const;
export type ReportFileFormat = (typeof reportFileFormats)[number];

export interface ReportCitation {
  findingId: string;
  evidenceVersionId: string;
  chunkId: string;
  title: string;
  sourceAnchor: string;
}

export interface ReportFinding {
  id: string;
  criterionReference: string;
  title: string;
  outcome: string;
  interpretation: string;
  action: string;
  recommendationNumber: string;
  review: "accepted" | "accepted-with-amendment";
  priority?: ReviewPriority;
  citations: ReportCitation[];
}

export interface ReportSection {
  title: string;
  body: string;
  findings: ReportFinding[];
  inventory?: ReportCitation[];
}

export interface ReportVersionSummary {
  id: string;
  version: number;
  status: "draft" | "issued";
  createdAt: string;
}

export interface ReportVersion extends ReportVersionSummary {
  assessmentId: string;
  title: string;
  documentControl: ReportDocumentControl;
  sections: ReportSection[];
  issuedBy: string | null;
}

export interface AssessmentReport {
  report: ReportVersion | null;
  versions: ReportVersionSummary[];
  latestVersion: number;
  issueBlockers: string[];
  stale: boolean;
}
import type { ReviewPriority } from "./assessment-review.ts";

