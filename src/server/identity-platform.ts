import { decodeProtectedHeader, errors, importX509, jwtVerify } from "jose";
import { identityFromClaims } from "./identity.ts";
import type { VerifyIdentity } from "./identity.ts";
import type { WorkloadToken } from "./google-workload-token.ts";

const certificateEndpoint = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

/** Preserve the existing server-only signature, tenant, MFA and revocation checks. */
export function identityPlatform(
  project: string,
  tenant: string,
  getWorkloadToken: WorkloadToken,
  fetchResponse = fetch,
): VerifyIdentity {
  let certificateCache: { values: Record<string, string>; expiresAt: number } | undefined;
  let certificateRefresh: Promise<void> | undefined;

  async function findCertificate(keyId: string) {
    if (certificateCache && certificateCache.expiresAt > Date.now()) {
      return certificateCache.values[keyId];
    }

    certificateRefresh ??= (async () => {
      const response = await fetchResponse(certificateEndpoint, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        throw new Error("identity_certificates_unavailable");
      }

      const cacheHeader = response.headers.get("cache-control") ?? "";
      const maximumAge = Number(/(?:^|,\s*)max-age=(\d+)/i.exec(cacheHeader)?.[1] ?? "0");

      certificateCache = {
        values: await response.json() as Record<string, string>,
        expiresAt: Date.now() + maximumAge * 1000,
      };
    })().finally(() => {
      certificateRefresh = undefined;
    });

    await certificateRefresh;
    return certificateCache?.values[keyId];
  }

  const accountEndpoint = "https://identitytoolkit.googleapis.com/v1/projects/" +
    `${encodeURIComponent(project)}/tenants/${encodeURIComponent(tenant)}/accounts:lookup`;

  return async (token) => {
    let protectedHeader;

    try {
      protectedHeader = decodeProtectedHeader(token);
    } catch {
      return null;
    }

    if (protectedHeader.alg !== "RS256" || typeof protectedHeader.kid !== "string" ||
        !/^[\w-]{1,128}$/.test(protectedHeader.kid)) {
      return null;
    }

    const certificate = await findCertificate(protectedHeader.kid);

    if (typeof certificate !== "string") {
      return null;
    }

    const signingKey = await importX509(certificate, "RS256");
    let verifiedClaims;

    try {
      const verifiedToken = await jwtVerify(token, signingKey, {
        algorithms: ["RS256"],
        audience: project,
        issuer: `https://securetoken.google.com/${project}`,
        requiredClaims: ["sub", "iat", "exp", "auth_time"],
        maxTokenAge: "1h",
      });

      verifiedClaims = verifiedToken.payload;
    } catch (error) {
      if (error instanceof errors.JOSEError) {
        return null;
      }

      throw error;
    }

    const identity = identityFromClaims(verifiedClaims, project, tenant);

    if (!identity) {
      return null;
    }

    // An otherwise valid token must stop working after disablement or revocation.
    const accountResponse = await fetchResponse(accountEndpoint, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${await getWorkloadToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ localId: [identity.subject] }),
    });

    if (!accountResponse.ok) {
      throw new Error("identity_account_lookup_unavailable");
    }

    const accountResult = await accountResponse.json() as {
      users?: Array<{ localId: string; disabled?: boolean; validSince?: string; emailVerified?: boolean }>;
    };

    const account = accountResult.users?.find((user) => user.localId === identity.subject);
    const validSince = account?.validSince;

    if (!account || (account.disabled !== undefined && account.disabled !== false) ||
        account.emailVerified !== true ||
        typeof validSince !== "string" || !/^\d+$/.test(validSince) ||
        !Number.isSafeInteger(Number(validSince)) ||
        typeof verifiedClaims.auth_time !== "number" ||
        verifiedClaims.auth_time < Number(validSince)) {
      return null;
    }

    return identity;
  };
}
