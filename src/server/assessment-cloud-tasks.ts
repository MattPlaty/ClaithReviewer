import { createHash } from "node:crypto";
import { readBoundedBody } from "./bounded-body.ts";
import { canonicalCloudRunOrigin } from "./cloud-run-identity.ts";
import type { WorkloadToken } from "./google-workload-token.ts";
import { requireIdentifier } from "./validation.ts";

export const assessmentTaskPath = "/internal/tasks/v2";

interface AssessmentQueueConfiguration {
  queue: string;
  workerOrigin: string;
  invocationAccount: string;
}

export type QueueAssessmentTask = (assignment: { taskId: string; generation: number }) => Promise<void>;

export function assessmentQueueConfiguration(queue: string | undefined, origin: string | undefined,
  invocationAccount: string | undefined): AssessmentQueueConfiguration | null {
  const queueProject = /^projects\/([a-z][a-z0-9-]{4,28}[a-z0-9])\/locations\/[a-z][a-z0-9-]{1,40}\/queues\/[A-Za-z0-9_-]{1,100}$/.exec(queue ?? "")?.[1];
  const workerOrigin = canonicalCloudRunOrigin(origin);
  if (!queue || !queueProject || !workerOrigin || !invocationAccount ||
      !/^[a-z][a-z0-9-]{4,29}@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(invocationAccount) ||
      !invocationAccount.endsWith(`@${queueProject}.iam.gserviceaccount.com`)) return null;
  return { queue, workerOrigin, invocationAccount };
}

export function googleAssessmentQueue(configuration: AssessmentQueueConfiguration, token: WorkloadToken,
  fetchResponse = fetch): QueueAssessmentTask {
  const verified = assessmentQueueConfiguration(configuration.queue, configuration.workerOrigin, configuration.invocationAccount);
  if (!verified) throw new Error("assessment_queue_configuration_invalid");
  const endpoint = new URL(`/v2/${verified.queue}/tasks`, "https://cloudtasks.googleapis.com");

  return async ({ taskId, generation }) => {
    const savedTaskId = requireIdentifier(taskId);
    if (!Number.isSafeInteger(generation) || generation < 1) throw new Error("assessment_delivery_generation_invalid");
    const deliveryId = createHash("sha256").update(`${savedTaskId}:${generation}`).digest("hex");
    const name = `${verified.queue}/tasks/${deliveryId}`;
    const response = await fetchResponse(endpoint, {
      method: "POST", headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ task: {
        name, dispatchDeadline: "150s", httpRequest: {
          url: new URL(assessmentTaskPath, verified.workerOrigin).href, httpMethod: "POST",
          headers: { "Content-Type": "application/json" },
          body: Buffer.from(JSON.stringify({ taskId: savedTaskId })).toString("base64"),
          oidcToken: { serviceAccountEmail: verified.invocationAccount, audience: verified.workerOrigin },
        },
      } }),
    });

    if (response.ok || response.status === 409) {
      const data = JSON.parse((await readBoundedBody(response.body, 32768)).toString("utf8")) as {
        name?: unknown;
        error?: { status?: unknown };
      };
      if ((response.ok && data.name === name) || (response.status === 409 && data.error?.status === "ALREADY_EXISTS")) return;
    } else {
      await response.body?.cancel();
    }
    throw new Error("assessment_queue_create_failed");
  };
}
