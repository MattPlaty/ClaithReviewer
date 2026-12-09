export type WorkloadToken = () => Promise<string>;

/** Use the Cloud Run service identity rather than a model or browser API key. */
export function workloadToken(fetchResponse = fetch): WorkloadToken {
  const metadataEndpoint = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
  let cachedToken: { value: string; expiresAt: number } | undefined;

  return async () => {
    if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) {
      return cachedToken.value;
    }

    const response = await fetchResponse(metadataEndpoint, {
      headers: { "Metadata-Flavor": "Google" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok || response.headers.get("Metadata-Flavor") !== "Google") {
      throw new Error("workload_identity_unavailable");
    }

    const tokenResponse = await response.json() as {
      access_token?: unknown;
      expires_in?: unknown;
    };

    if (typeof tokenResponse.access_token !== "string" || !tokenResponse.access_token ||
        typeof tokenResponse.expires_in !== "number" ||
        !Number.isFinite(tokenResponse.expires_in) || tokenResponse.expires_in <= 0) {
      throw new Error("workload_identity_unavailable");
    }

    cachedToken = {
      value: tokenResponse.access_token,
      expiresAt: Date.now() + tokenResponse.expires_in * 1000,
    };

    return cachedToken.value;
  };
}
