import { readBoundedBody } from "./bounded-body.ts";

export function canonicalCloudRunOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const service = new URL(value);
    if (service.protocol !== "https:" || !service.hostname.endsWith(".run.app") || service.port ||
        service.username || service.password || service.pathname !== "/" || service.search || service.hash) return null;
    return service.origin;
  } catch {
    return null;
  }
}

export function cloudRunIdentityToken(origin: string, fetchResponse = fetch) {
  const audience = canonicalCloudRunOrigin(origin);
  if (!audience) throw new Error("cloud_run_audience_invalid");
  const identityUrl = new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
  identityUrl.searchParams.set("audience", audience);

  return async (signal?: AbortSignal) => {
    const budget = AbortSignal.timeout(5000);
    const response = await fetchResponse(identityUrl, {
      headers: { "Metadata-Flavor": "Google" }, redirect: "error", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, budget]) : budget,
    });
    if (!response.ok || response.headers.get("Metadata-Flavor") !== "Google") throw new Error("cloud_run_identity_unavailable");
    const token = (await readBoundedBody(response.body, 8192)).toString("ascii").trim();
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("cloud_run_identity_invalid");
    return token;
  };
}

