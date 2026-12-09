import { ApplicationError } from "./application-error.ts";

export async function readBoundedBody(body: ReadableStream<Uint8Array> | null, maximumBytes: number): Promise<Buffer> {
  if (!body) throw new ApplicationError(400, "body_required", "A request body is required.");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      received += next.value.byteLength;
      if (received > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApplicationError(413, "request_too_large", "The file or request exceeds its size limit.");
      }
      chunks.push(next.value);
    }
    return Buffer.concat(chunks, received);
  } finally {
    reader.releaseLock();
  }
}
