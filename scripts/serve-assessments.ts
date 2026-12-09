import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { configureAssessmentService } from "../src/server/assessment-service-runtime.ts";

function serviceRequest(incoming: IncomingMessage, origin: string) {
  const path = incoming.url;
  const method = incoming.method;
  if (!path?.startsWith("/") || path.startsWith("//") || !method) return null;
  const headers = new Headers();
  for (const [name, values] of Object.entries(incoming.headers)) {
    if (typeof values === "string") headers.set(name, values);
    else if (Array.isArray(values)) for (const value of values) headers.append(name, value);
  }
  const requestOptions: RequestInit & { duplex: "half" } = { method, headers, duplex: "half" };
  const contentLength = headers.get("content-length");
  if (method === "POST" && ((contentLength !== null && contentLength !== "0") || headers.has("transfer-encoding"))) {
    requestOptions.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
  }
  return new Request(new URL(path, origin), requestOptions);
}

const runtime = configureAssessmentService(process.env);
if (!runtime) {
  console.error("cliath.assessment_service_configuration_missing");
  process.exitCode = 1;
} else {
  const server = createServer({ requestTimeout: 170000 }, async (incoming, outgoing) => {
    try {
      const request = serviceRequest(incoming, runtime.origin);
      const response = request ? await runtime.handler(request) : new Response(null, { status: 400 });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end();
    } catch {
      console.error("cliath.assessment_request_failed");
      outgoing.writeHead(503).end();
    }
  });
  server.on("error", () => {
    console.error("cliath.assessment_server_error");
    process.exitCode = 1;
  });
  process.once("SIGTERM", () => server.close(() => { void runtime.close(); }));
  server.listen(runtime.port, "0.0.0.0");
}
