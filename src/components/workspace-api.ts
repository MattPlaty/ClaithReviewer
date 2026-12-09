import type { BrowserUser } from "./browser-identity.ts";
import { applicationAuthorizationHeader } from "../application-authorization.ts";

export interface WorkspaceRecord {
  id: string;
  clientName: string;
  description: string;
}

export interface ProjectRecord {
  id: string;
  clientWorkspaceId: string;
  name: string;
  scopeDescription: string;
  state: "open" | "closed" | "archived";
  recordVersion: number;
  readyForManualReview: boolean;
}

export interface ProjectDetail extends ProjectRecord {
  agent: { id: string; templateVersion: string; knowledgeVersion: string } | null;
}

export type AccountRole = "consultant" | "administrator";

const errorMessages: Record<string, string> = {
  authentication_required: "Your sign-in is no longer valid. Sign out and sign in again.",
  account_unavailable: "Your account is unavailable. Ask your Cliath administrator to check your invitation.",
  application_not_configured: "This development service is waiting for its database and sign-in configuration.",
  agent_template_unavailable: "Ask your Cliath administrator to publish a development agent template.",
  assessment_intake_unavailable: "New assessment requests are unavailable in this environment.",
  project_allowance_exhausted: "You have reached your open project limit. Close another project or ask your Cliath administrator to raise your limit.",
  stale_project_version: "This project changed in another session. Review the latest status and try again.",
  operation_unavailable: "Cliath could not complete the request. Try again.",
};

export type WorkspaceApi = ReturnType<typeof workspaceApi>;

export class WorkspaceRequestError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type RequestOptions = {
  method?: "POST" | "PATCH";
  body?: Record<string, unknown>;
  signal?: AbortSignal;
  idempotencyKey?: string;
};

type EvidenceUpload = { file: File; requestId: string; replacement?: string };

async function readApiResponse(response: Response) {
  const data = await response.json().catch(() => null);
  if (data === null) {
    if (response.type === "opaqueredirect" || response.headers.has("X-Goog-IAP-Generated-Response") ||
      response.status === 401 || response.status === 403) {
      throw new Error("Reopen Cliath and sign in with your approved Google account.");
    }
    throw new Error("Cliath received an unexpected response. Reload the page and try again.");
  }
  if (!response.ok) {
    const code = typeof data.error === "string" ? data.error : "request_failed";
    throw new WorkspaceRequestError(code, errorMessages[code] ?? data.message ?? "Cliath could not complete the request.");
  }
  return data;
}

export function workspaceApi(user: BrowserUser) {
  async function send(path: string, options: RequestOptions, accept: string, upload?: EvidenceUpload) {
    const headers = new Headers({
      Accept: accept,
      [applicationAuthorizationHeader]: `Bearer ${await user.getIdToken()}`,
    });
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
    if (upload) {
      headers.set("Content-Type", "application/octet-stream");
      headers.set("X-Cliath-File-Name", encodeURIComponent(upload.file.name));
      headers.set("Idempotency-Key", upload.requestId);
      if (upload.replacement) headers.set("X-Cliath-Replaces", upload.replacement);
    } else if (options.body) {
      headers.set("Content-Type", "application/json");
    }

    return fetch(`/api/${path}`, {
      method: options.method ?? "GET",
      headers,
      body: upload?.file ?? (options.body ? JSON.stringify(options.body) : undefined),
      cache: "no-store",
      // IAP uses its own cookie. Keep it on this same-origin request.
      credentials: "same-origin",
      // Keep the application token on this origin if the gateway redirects.
      redirect: "manual",
      signal: options.signal,
    });

  }
  async function request<Result>(path: string, options: RequestOptions = {}): Promise<Result> {
    return (await readApiResponse(await send(path, options, "application/json"))) as Result;
  }
  async function download(path: string): Promise<Blob> {
    const response = await send(path, {}, "*/*");
    if (!response.ok) await readApiResponse(response);
    if (!response.headers.get("Content-Disposition")?.startsWith("attachment;")) {
      throw new Error("Cliath did not receive a downloadable report.");
    }
    return response.blob();
  }
  async function uploadEvidence<Result>(path: string, upload: EvidenceUpload): Promise<Result> {
    return (await readApiResponse(await send(path, { method: "POST" }, "application/json", upload))) as Result;
  }
  return Object.assign(request, { download, uploadEvidence });
}
