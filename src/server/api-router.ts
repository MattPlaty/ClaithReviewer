import type { Database } from "./database.ts";
import { withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import type { VerifyIdentity } from "./identity.ts";
import { ApplicationError } from "./application-error.ts";
import { createClientWorkspace, listClientWorkspaces } from "./workspace-service.ts";
import { createProject, getProject, listProjects, changeProjectState, setManualReviewReadiness } from "./project-service.ts";
import type { ProjectState } from "./project-service.ts";
import { appendProjectMessage, readProjectMemory } from "./project-memory.ts";
import { listConsultantUsage, setProjectAllowance, setConsultantState } from "./administration-service.ts";
import { createAgentTask, listAgentTasks } from "./agent-task-service.ts";
import { addEvidenceReference, listEvidenceReferences } from "./project-evidence-references.ts";
import { listProjectAssessments, readProjectAssessment, saveAssessmentReview } from "./project-assessments.ts";
import { changeAssessmentReport, getAssessmentReport, readReportDownload } from "./assessment-reports.ts";
import { reportFileFormats } from "../domain/assessment-report.ts";
import { renderReport, reportFileTypes } from "./report-exports.ts";
import { downloadProjectEvidence, listProjectEvidence, readProjectEvidenceExtracts,
  uploadProjectEvidence, withdrawProjectEvidence } from "./project-evidence.ts";
import { searchProjectEvidence } from "./project-retrieval.ts";
import { readProjectKnowledge } from "./project-knowledge.ts";
import { readProjectUsage } from "./project-usage.ts";
import { getProjectQuestion, listProjectQuestions } from "./project-questions.ts";
import { readQuestionInput, readQuestionScope } from "./question-input.ts";
import type { EvidenceStorage } from "./evidence-storage.ts";
import { readBoundedBody } from "./bounded-body.ts";
import type { TaskReservation } from "./agent-task-service.ts";
import { applicationAuthorizationHeader } from "../application-authorization.ts";

export function apiReply(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json") {
    throw new ApplicationError(415, "json_required", "Send an application/json request.");
  }

  if (!request.body) {
    throw new ApplicationError(400, "invalid_json", "A request body is required.");
  }
  const body = await readBoundedBody(request.body, 65536);
  try {
    const parsedBody = JSON.parse(body.toString("utf8"));

    if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
      throw new Error("An object is required.");
    }

    return parsedBody as Record<string, unknown>;
  } catch {
    throw new ApplicationError(400, "invalid_json", "The request body is invalid.");
  }
}

function requireFields(body: Record<string, unknown>, allowedFields: string[]): void {
  if (Object.keys(body).some((field) => !allowedFields.includes(field))) {
    throw new ApplicationError(400, "unexpected_field", "The request contains an unsupported field.");
  }
}

interface ApiDependencies {
  database: Database;
  verifyIdentity: VerifyIdentity;
  applicationOrigin: string;
  taskReservation?: TaskReservation;
  assessmentReservation?: TaskReservation;
  questionReservation?: TaskReservation;
  evidenceStorage?: EvidenceStorage;
}

interface RouteContext {
  request: Request;
  identity: VerifiedIdentity;
  route: string[];
  method: string;
  dependencies: ApiDependencies;
}

async function handleWorkspaceRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies } = context;
  const { database } = dependencies;

  if (route.length === 1 && route[0] === "workspaces") {
    if (method === "GET") {
      return apiReply(200, { workspaces: await listClientWorkspaces(database, identity) });
    }

    if (method === "POST") {
      const body = await readJsonObject(request);
      requireFields(body, ["clientName", "description"]);
      return apiReply(201, await createClientWorkspace(database, identity, {
        clientName: body.clientName, description: body.description,
      }));
    }
  }

  if (route.length === 3 && route[0] === "workspaces" && route[2] === "projects") {
    if (method === "GET") {
      return apiReply(200, { projects: await listProjects(database, identity, route[1]) });
    }

    if (method === "POST") {
      const body = await readJsonObject(request);
      requireFields(body, ["name", "scopeDescription"]);
      return apiReply(201, await createProject(database, identity, route[1], {
        name: body.name, scopeDescription: body.scopeDescription,
      }));
    }
  }

  return null;
}

async function handleProjectRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies } = context;
  const { database } = dependencies;

  if (route[0] === "projects" && route.length >= 2) {
    const projectId = route[1];

    if (route.length === 2 && method === "GET") {
      return apiReply(200, await getProject(database, identity, projectId));
    }

    if (route.length === 3 && route[2] === "usage" && method === "GET") {
      return apiReply(200, await readProjectUsage(database, identity, projectId, new URL(request.url).searchParams.get("days")));
    }

    if (route.length === 3 && route[2] === "state" && method === "PATCH") {
      const body = await readJsonObject(request);
      requireFields(body, ["state", "recordVersion"]);
      return apiReply(200, await changeProjectState(database, identity, projectId,
        body.state as ProjectState, body.recordVersion as number));
    }

    if (route.length === 3 && route[2] === "preparation" && method === "PATCH") {
      const body = await readJsonObject(request);
      requireFields(body, ["readyForManualReview", "recordVersion"]);
      return apiReply(200, await setManualReviewReadiness(database, identity, projectId,
        body.readyForManualReview, body.recordVersion));
    }

    if (route.length === 3 && route[2] === "memory") {
      if (method === "GET") {
        return apiReply(200, { entries: await readProjectMemory(database, identity, projectId) });
      }

      if (method === "POST") {
        const body = await readJsonObject(request);
        requireFields(body, ["content"]);
        return apiReply(201, await appendProjectMessage(database, identity, projectId, body.content));
      }
    }

    if (route.length === 3 && route[2] === "evidence-references") {
      if (method === "GET") {
        return apiReply(200, { references: await listEvidenceReferences(database, identity, projectId) });
      }

      if (method === "POST") {
        const body = await readJsonObject(request);
        requireFields(body, ["title", "evidenceType", "sourceReference", "note"]);
        return apiReply(201, await addEvidenceReference(database, identity, projectId, {
          title: body.title,
          evidenceType: body.evidenceType,
          sourceReference: body.sourceReference,
          note: body.note,
        }));
      }
    }

    if (route.length === 3 && route[2] === "tasks") {
      if (method === "GET") {
        return apiReply(200, { tasks: await listAgentTasks(database, identity, projectId) });
      }

      if (method === "POST") {
        if (!dependencies.taskReservation) {
          return apiReply(503, { error: "task_processing_not_configured" });
        }

        const body = await readJsonObject(request);
        requireFields(body, ["taskType", "question", "evidenceVersionIds"]);
        const task = await createAgentTask(database, identity, projectId,
          request.headers.get("idempotency-key") ?? "", { taskType: body.taskType,
            question: body.question, evidenceVersionIds: body.evidenceVersionIds },
          dependencies.taskReservation);

        return apiReply(task.created ? 202 : 200, task);
      }
    }
  }

  return null;
}

async function handleAdministrationRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies } = context;
  const { database } = dependencies;

  if (route[0] === "admin" && route[1] === "consultants") {
    if (route.length === 2 && method === "GET") {
      return apiReply(200, { consultants: await listConsultantUsage(database, identity) });
    }

    if (route.length === 4 && method === "PATCH") {
      const body = await readJsonObject(request);

      if (route[3] === "allowance") {
        requireFields(body, ["maximumOpenProjects"]);
        return apiReply(200, await setProjectAllowance(database, identity,
          route[2], body.maximumOpenProjects));
      }

      if (route[3] === "state") {
        requireFields(body, ["state"]);
        return apiReply(200, await setConsultantState(database, identity,
          route[2], body.state));
      }
    }
  }

  return null;
}

async function handleKnowledgeRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies: { database } } = context;
  if (route.length !== 3 || route[0] !== "projects" || route[2] !== "knowledge" || method !== "POST") return null;

  // Search terms can contain client names or sensitive details. Send them in the body, outside request URLs.
  const body = await readJsonObject(request);
  requireFields(body, ["scope", "query", "assessmentId"]);
  return apiReply(200, await readProjectKnowledge(database, identity, route[1], {
    scope: body.scope, query: body.query, assessmentId: body.assessmentId,
  }));
}

async function handleQuestionRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies: { database, questionReservation } } = context;
  const [resource, projectId, collection, questionId] = route;
  if (resource !== "projects" || collection !== "questions") return null;
  if (route.length === 3 && method === "GET") {
    const assessmentId = new URL(request.url).searchParams.get("assessmentId") ?? undefined;
    const scope = readQuestionScope(assessmentId ? "assessment" : "library", assessmentId);
    return apiReply(200, { enabled: Boolean(questionReservation), questions: await listProjectQuestions(database, identity, projectId, scope) });
  }
  if (route.length === 3 && method === "POST") {
    if (!questionReservation) return apiReply(503, { error: "question_intake_unavailable" });
    const body = await readJsonObject(request);
    requireFields(body, ["question", "scope", "assessmentId"]);
    const question = readQuestionInput(body.question, body.scope, body.assessmentId);
    const task = await createAgentTask(database, identity, projectId, request.headers.get("idempotency-key") ?? "",
      { taskType: "project_question", ...question }, questionReservation);
    return apiReply(task.created ? 202 : 200, task);
  }
  if (route.length === 4 && method === "GET") return apiReply(200, await getProjectQuestion(database, identity, projectId, questionId));
  return null;
}

async function handleAssessmentRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies: { database, assessmentReservation } } = context;
  const [resource, projectId, collection, assessmentId, findingCollection, findingId, review] = route;
  if (resource !== "projects" || collection !== "assessments") return null;

  if (route.length === 3 && method === "GET") {
    return apiReply(200, { ...await listProjectAssessments(database, identity, projectId), intakeEnabled: !!assessmentReservation });
  }

  if (route.length === 3 && method === "POST") {
    if (!assessmentReservation) return apiReply(503, { error: "assessment_intake_unavailable" });
    const body = await readJsonObject(request);
    requireFields(body, ["assessment", "evidenceVersionIds"]);
    if (body.assessment === undefined) throw new ApplicationError(400, "assessment_request_invalid", "Enter the assessment details.");

    const task = await createAgentTask(database, identity, projectId, request.headers.get("idempotency-key") ?? "",
      { taskType: "evidence_review", assessment: body.assessment, evidenceVersionIds: body.evidenceVersionIds }, assessmentReservation);
    return apiReply(task.created ? 202 : 200, task);
  }

  if (route.length === 4 && method === "GET") {
    return apiReply(200, await readProjectAssessment(database, identity, projectId, assessmentId));
  }

  if (route.length === 7 && findingCollection === "findings" && review === "review" && method === "POST") {
    const body = await readJsonObject(request);
    requireFields(body, ["decision", "note", "reviewDate", "previousRevision", "priority"]);
    const savedReview = await saveAssessmentReview(database, identity, projectId, assessmentId, findingId, {
      decision: body.decision, note: body.note, reviewDate: body.reviewDate, previousRevision: body.previousRevision,
      priority: body.priority,
    });
    return apiReply(201, savedReview);
  }

  return null;
}

async function handleReportRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies: { database, applicationOrigin } } = context;
  const [resource, projectId, collection, assessmentId, report, operation, versionId, file, requestedFormat] = route;
  if (resource !== "projects" || collection !== "assessments" || report !== "report") return null;

  if (route.length === 5 && method === "GET") {
    return apiReply(200, await getAssessmentReport(database, identity, projectId, assessmentId));
  }
  if (route.length === 7 && operation === "versions" && method === "GET") {
    return apiReply(200, await getAssessmentReport(database, identity, projectId, assessmentId, versionId));
  }
  if (route.length === 9 && operation === "versions" && file === "file" && method === "GET") {
    const format = reportFileFormats.find((candidate) => candidate === requestedFormat);
    if (!format) throw new ApplicationError(400, "report_format_invalid", "Choose a supported report format.");
    const savedReport = await readReportDownload(database, identity, projectId, assessmentId, versionId);
    const content = await renderReport(savedReport, projectId, applicationOrigin, format);
    return new Response(content, {
      headers: {
        "Content-Type": reportFileTypes[format],
        "Content-Disposition": `attachment; filename="cliath-report-${savedReport.assessmentId}-v${savedReport.version}.${format}"`,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (route.length === 5 && method === "POST") {
    const body = await readJsonObject(request);
    requireFields(body, ["previousVersion"]);
    const result = await changeAssessmentReport(database, identity, projectId, assessmentId, body.previousVersion, { kind: "draft" });
    return apiReply(201, result);
  }
  if (route.length === 6 && operation === "section" && method === "PATCH") {
    const body = await readJsonObject(request);
    requireFields(body, ["previousVersion", "index", "body"]);
    const result = await changeAssessmentReport(database, identity, projectId, assessmentId, body.previousVersion,
      { kind: "section", index: body.index, body: body.body });
    return apiReply(201, result);
  }
  if (route.length === 6 && operation === "document-control" && method === "PATCH") {
    const body = await readJsonObject(request);
    requireFields(body, ["previousVersion", "fields"]);
    const result = await changeAssessmentReport(database, identity, projectId, assessmentId, body.previousVersion,
      { kind: "document-control", fields: body.fields });
    return apiReply(201, result);
  }
  if (route.length === 6 && operation === "issue" && method === "POST") {
    const body = await readJsonObject(request);
    requireFields(body, ["previousVersion", "confirmIssue"]);
    const result = await changeAssessmentReport(database, identity, projectId, assessmentId, body.previousVersion,
      { kind: "issue", confirmIssue: body.confirmIssue });
    return apiReply(201, result);
  }
  return null;
}

async function handleEvidenceRoutes(context: RouteContext): Promise<Response | null> {
  const { request, identity, route, method, dependencies: { database, evidenceStorage } } = context;
  const [resource, projectId, collection, item, action] = route;
  if (resource !== "projects" || collection !== "evidence") return null;

  if (route.length === 3 && method === "GET") {
    const files = await listProjectEvidence(database, identity, projectId);
    return apiReply(200, { files, uploadsEnabled: Boolean(evidenceStorage) });
  }
  if (route.length === 3 && method === "POST") {
    if (!evidenceStorage) return apiReply(503, { error: "evidence_storage_not_configured" });
    const uploaded = await uploadProjectEvidence(database, identity, projectId, evidenceStorage, request);
    return apiReply(uploaded.created ? 201 : 200, uploaded.file);
  }
  if (route.length === 4 && item === "search") {
    if (method !== "POST") {
      const response = apiReply(405, { error: "evidence_search_post_required", message: "Send the search in a JSON request body." });
      response.headers.set("Allow", "POST");
      return response;
    }

    const body = await readJsonObject(request);
    requireFields(body, ["query"]);
    return apiReply(200, { matches: await searchProjectEvidence(database, identity, projectId, { query: body.query }) });
  }
  if (route.length === 5 && action === "extracts" && method === "GET") {
    return apiReply(200, { extracts: await readProjectEvidenceExtracts(database, identity, projectId, item) });
  }
  if (route.length === 6 && action === "extracts" && method === "GET") {
    const [excerpt] = await readProjectEvidenceExtracts(database, identity, projectId, item, route[5]);
    return apiReply(200, { excerpt });
  }
  if (route.length === 5 && action === "withdraw" && method === "POST") {
    requireFields(await readJsonObject(request), []);
    return apiReply(200, await withdrawProjectEvidence(database, identity, projectId, item));
  }
  if (route.length === 5 && action === "file" && method === "GET") {
    if (!evidenceStorage) return apiReply(503, { error: "evidence_storage_not_configured" });
    const { filename, bytes } = await downloadProjectEvidence(database, identity, projectId, item, evidenceStorage);
    const encodedFilename = encodeURIComponent(filename).replace(/['()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="evidence"; filename*=UTF-8''${encodedFilename}`,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return null;
}

/** Dependencies are supplied by the server, never constructed from request data. */
export function createApiRouter(dependencies: ApiDependencies) {
  return async (request: Request): Promise<Response> => {
    try {
      const authorization = request.headers.get(applicationAuthorizationHeader) ??
        request.headers.get("Authorization") ?? "";

      if (!authorization.startsWith("Bearer ") || authorization.length > 16384) {
        return apiReply(401, { error: "authentication_required" });
      }

      const identity = await dependencies.verifyIdentity(authorization.slice(7));

      if (!identity) {
        return apiReply(401, { error: "authentication_required" });
      }

      const method = request.method;
      const changesData = ["POST", "PATCH", "DELETE", "PUT"].includes(method);

      if (changesData && request.headers.get("origin") !== dependencies.applicationOrigin) {
        return apiReply(403, { error: "origin_denied" });
      }

      const route = new URL(request.url).pathname.split("/").filter(Boolean).slice(1);
      if (method === "GET" && route.length === 1 && route[0] === "account") {
        const account = await withAccountContext(dependencies.database, identity,
          async (_transaction, currentAccount) => ({ role: currentAccount.role }));
        return apiReply(200, account);
      }

      const context = { request, identity, route, method, dependencies };
      const routeHandlers = [
        handleWorkspaceRoutes,
        handleProjectRoutes,
        handleAssessmentRoutes,
        handleKnowledgeRoutes,
        handleQuestionRoutes,
        handleReportRoutes,
        handleEvidenceRoutes,
        handleAdministrationRoutes,
      ];

      for (const handleRoute of routeHandlers) {
        const response = await handleRoute(context);

        if (response) {
          return response;
        }
      }

      return apiReply(404, { error: "route_unavailable" });
    } catch (error) {
      if (error instanceof ApplicationError) {
        return apiReply(error.status, { error: error.code, message: error.message });
      }

      // Detailed database and provider errors can contain private data.
      console.error("cliath.api_operation_failed");
      return apiReply(503, { error: "operation_unavailable" });
    }
  };
}
