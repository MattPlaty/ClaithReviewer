import { readBoundedBody } from "./bounded-body.ts";
import { canonicalCloudRunOrigin, cloudRunIdentityToken } from "./cloud-run-identity.ts";
import type { DocumentParser } from "./evidence-processing.ts";

const maximumReplyBytes = 8 * 1024 * 1024;

export { canonicalCloudRunOrigin as documentParserOrigin };

export function googleDocumentParser(origin: string, fetchResponse = fetch): DocumentParser {
  const audience = canonicalCloudRunOrigin(origin);
  if (!audience) throw new Error("cliath_parser_origin_invalid");
  const identity = cloudRunIdentityToken(audience, fetchResponse);

  return async (original, mediaType) => {
    const response = await fetchResponse(new URL("/extract", audience), {
      method: "POST",
      headers: { Authorization: `Bearer ${await identity()}`, "Content-Type": mediaType },
      body: new Uint8Array(original), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(90000),
    });
    if (!response.ok || response.headers.get("content-type") !== "application/json") {
      await response.body?.cancel();
      throw new Error("cliath_parser_unavailable");
    }
    const body = await readBoundedBody(response.body, maximumReplyBytes);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown;
  };
}
