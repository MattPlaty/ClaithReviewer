import { assessmentTaskPath } from "./assessment-cloud-tasks.ts";
import type { QueueAssessmentTask } from "./assessment-cloud-tasks.ts";
import { dispatchAssessments } from "./assessment-dispatch.ts";
import { runProjectAgentTask } from "./assessment-worker.ts";
import type { AssessmentAgent } from "./assessment-worker.ts";
import type { QuestionAgent } from "./project-question-work.ts";
import { readBoundedBody } from "./bounded-body.ts";
import type { Database } from "./database.ts";
import { requireIdentifier } from "./validation.ts";

export const assessmentDispatchPath = "/internal/assessment-dispatch";

type ServiceDependencies = { database: Database; verifyCaller: (request: Request) => Promise<boolean> } & (
  | { mode: "dispatch"; enqueue: QueueAssessmentTask }
  | { mode: "worker"; executeAgent: AssessmentAgent; executeQuestion?: QuestionAgent }
);

function reply(status: number): Response {
  return new Response(null, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

async function bodyObject(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json") throw new Error("invalid_content_type");
  const body = await readBoundedBody(request.body, 4096);
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_request_body");
  return parsed as Record<string, unknown>;
}

export function assessmentService(dependencies: ServiceDependencies) {
  const expectedPath = dependencies.mode === "dispatch" ? assessmentDispatchPath : assessmentTaskPath;

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/healthz" && request.method === "GET") return reply(204);
    if (url.pathname !== expectedPath || url.search) return reply(404);
    if (request.method !== "POST") return reply(405);
    if (!await dependencies.verifyCaller(request)) return reply(401);

    let taskId: string | undefined;
    try {
      const body = dependencies.mode === "dispatch" && !request.body ? {} : await bodyObject(request);
      const fields = Object.keys(body);
      if (dependencies.mode === "worker") {
        if (fields.length !== 1 || fields[0] !== "taskId") return reply(400);
        taskId = requireIdentifier(body.taskId);
      } else if (fields.length > 0) return reply(400);
    } catch {
      return reply(400);
    }

    try {
      if (dependencies.mode === "dispatch") {
        const counts = await dispatchAssessments(dependencies.database, dependencies.enqueue);
        console.log(JSON.stringify({ event: "cliath.assessment_dispatch", ...counts }));
        return reply(204);
      }
      if (!taskId) return reply(400);

      const result = await runProjectAgentTask(dependencies.database, taskId, dependencies.executeAgent, dependencies.executeQuestion);
      if (["succeeded", "failed", "cancelled", "missing"].includes(result.status)) return reply(204);
      return reply(503);
    } catch {
      console.error(`cliath.assessment_${dependencies.mode}_unavailable`);
      return reply(503);
    }
  };
}
