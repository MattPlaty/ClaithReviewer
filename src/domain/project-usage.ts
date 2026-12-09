import type { AssessmentMode } from "./assessment-catalogue.ts";
import type { EvidenceVersionState } from "./project-evidence.ts";

export const projectUsagePeriods = [7, 30, 90] as const;
export type ProjectUsagePeriod = (typeof projectUsagePeriods)[number];
export type UsageWorkflow = AssessmentMode | "evidence-review" | "project-question";
export type UsageTaskState = "pending_dispatch" | "queued" | "running" | "succeeded" | "failed" | "cancelled";

interface TokenBreakdown {
  inputTokens: string | null;
  outputTokens: string | null;
  cachedInputTokens: string | null;
  reasoningTokens: string | null;
}

export interface ProjectUsage {
  days: ProjectUsagePeriod;
  fromDate: string;
  toDate: string;
  requests: { state: UsageTaskState; count: number }[];
  totals: TokenBreakdown & { receipts: number; tokens: string; costGbp: string };
  heldReservations: { tasks: number; tokens: string; costGbp: string };
  evidence: { state: EvidenceVersionState; count: number }[];
  daily: { date: string; tokens: string }[];
  byWorkflow: { workflow: UsageWorkflow; requests: number; receipts: number; tokens: string; costGbp: string }[];
  byModel: (TokenBreakdown & { modelId: string | null; receipts: number; tokens: string; costGbp: string })[];
  recent: { id: string; occurredAt: string; workflow: UsageWorkflow; state: UsageTaskState;
    modelId: string | null; tokens: string; costGbp: string }[];
}
