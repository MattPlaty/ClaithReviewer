import type { TaskReservation } from "./agent-task-service.ts";

export interface AssessmentUsageReceipt extends TaskReservation {
  modelId?: string;
  inputTokens?: string;
  outputTokens?: string;
  cachedInputTokens?: string;
  reasoningTokens?: string;
}

const modelIdentifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

function isTokenCount(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,17})$/.test(value);
}

/** Keep measured totals from old adapters and ignore unverified optional breakdowns. */
export function readAssessmentUsageReceipt(value: unknown): AssessmentUsageReceipt | undefined {
  if (!value || typeof value !== "object") return undefined;
  const details = value as Record<string, unknown>;
  const { tokens, costGbp, modelId, inputTokens, outputTokens, cachedInputTokens, reasoningTokens } = details;
  if (!isTokenCount(tokens) || typeof costGbp !== "string" || !/^\d{1,12}(?:\.\d{1,6})?$/.test(costGbp)) {
    return undefined;
  }
  const receipt: AssessmentUsageReceipt = { tokens, costGbp };
  if (typeof modelId !== "string" || !modelIdentifier.test(modelId)) return receipt;

  receipt.modelId = modelId;
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens) ||
      BigInt(inputTokens) + BigInt(outputTokens) !== BigInt(tokens)) return receipt;

  receipt.inputTokens = inputTokens;
  receipt.outputTokens = outputTokens;
  if (isTokenCount(cachedInputTokens) && BigInt(cachedInputTokens) <= BigInt(inputTokens)) {
    receipt.cachedInputTokens = cachedInputTokens;
  }
  if (isTokenCount(reasoningTokens) && BigInt(reasoningTokens) <= BigInt(outputTokens)) {
    receipt.reasoningTokens = reasoningTokens;
  }
  return receipt;
}
