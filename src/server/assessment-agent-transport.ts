import type { AssessmentAgent } from "./assessment-worker.ts";
import type { QuestionAgent } from "./project-question-work.ts";
import { readAssessmentUsageReceipt } from "./assessment-usage-receipt.ts";
import { readBoundedBody } from "./bounded-body.ts";
import { canonicalCloudRunOrigin, cloudRunIdentityToken } from "./cloud-run-identity.ts";

export const agentAssessmentPath = "/internal/assessments/v2";
export const agentQuestionPath = "/internal/questions/v1";
const maximumPacketBytes = 2 * 1024 * 1024;
const maximumReplyBytes = 4 * 1024 * 1024;

const restrictedStandardsReferences = [
  /\bISO(?=\b|\d)/i,
  /\bBS(?:[\s-]*EN)?[\s-]*\d{3,5}\b/i,
  /\b(?:BSI|British[\s-]+Standards)\b/i,
  /\b(?:iso\.org|bsigroup\.com)\b/i,
];

export class AgentContentBlockedError extends Error {
  constructor() {
    super("This request refers to external standards. Use Cliath Framework v0.2.");
  }
}

function cloudAgentTransport(origin: string, path: string, resultField: "draft" | "answer", fetchResponse: typeof fetch) {
  const audience = canonicalCloudRunOrigin(origin);
  if (!audience) throw new Error("assessment_adapter_origin_invalid");
  const token = cloudRunIdentityToken(audience, fetchResponse);
  const endpoint = new URL(path, audience);

  return async (packet: { taskId: string }, signal: AbortSignal) => {
    const body = JSON.stringify(packet);
    if (Buffer.byteLength(body, "utf8") > maximumPacketBytes) throw new Error("assessment_packet_limit_exceeded");
        const textForPolicy = body.normalize("NFKC").replace(/\\[nrt]/g, " ");
    if (restrictedStandardsReferences.some((pattern) => pattern.test(textForPolicy))) {
      throw new AgentContentBlockedError();
    }
    const response = await fetchResponse(endpoint, {
      method: "POST", signal, redirect: "error", cache: "no-store",
      headers: { Authorization: `Bearer ${await token(signal)}`, "Content-Type": "application/json", "Idempotency-Key": packet.taskId },
      body,
    });
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json") {
      await response.body?.cancel();
      throw new Error("assessment_adapter_unavailable");
    }

    const data = await readBoundedBody(response.body, maximumReplyBytes);
    const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)) as {
      taskId?: unknown; draft?: unknown; answer?: unknown; usage?: unknown;
    } | null;
    const usage = readAssessmentUsageReceipt(result?.usage);
    // A deployable adapter always returns its actual receipt. In-process test
    // agents can still exercise drafting without calling a billable model.
    if (!result || typeof result !== "object" || result.taskId !== packet.taskId || !(resultField in result) || !usage) {
      throw new Error("assessment_adapter_receipt_invalid");
    }
    return { result: result[resultField], usage };
  };
}

export function cloudAssessmentAgent(origin: string, fetchResponse = fetch): AssessmentAgent {
  const request = cloudAgentTransport(origin, agentAssessmentPath, "draft", fetchResponse);
  return async (packet, signal) => {
    const { result, usage } = await request(packet, signal);
    return { draft: result, usage };
  };
}

export function cloudQuestionAgent(origin: string, fetchResponse = fetch): QuestionAgent {
  const request = cloudAgentTransport(origin, agentQuestionPath, "answer", fetchResponse);
  return async (packet, signal) => {
    const { result, usage } = await request(packet, signal);
    return { answer: result, usage };
  };
}
