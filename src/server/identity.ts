import type { VerifiedIdentity } from "./access-context.ts";

export type VerifyIdentity = (token: string) => Promise<VerifiedIdentity | null>;

interface IdentityClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  iat?: unknown;
  exp?: unknown;
  auth_time?: unknown;
  email_verified?: unknown;
  firebase?: { tenant?: unknown; sign_in_second_factor?: unknown };
}

/** Signature and revocation verification must happen before this claim check. */
export function identityFromClaims(
  claims: IdentityClaims,
  expectedProject: string,
  expectedTenant: string,
  currentTime = Math.floor(Date.now() / 1000),
): VerifiedIdentity | null {
  const hasValidSubject = typeof claims.sub === "string" &&
    claims.sub.length > 0 && claims.sub.length <= 128;

  const hasValidTimes = typeof claims.exp === "number" &&
    Number.isSafeInteger(claims.exp) && claims.exp > currentTime &&
    typeof claims.iat === "number" && Number.isSafeInteger(claims.iat) &&
    claims.iat <= currentTime && typeof claims.auth_time === "number" &&
    Number.isSafeInteger(claims.auth_time) && claims.auth_time > 0 &&
    claims.auth_time <= claims.iat;

  const hasCompletedMfa = claims.firebase?.sign_in_second_factor === "totp" ||
    claims.firebase?.sign_in_second_factor === "phone";

  if (
    claims.iss !== `https://securetoken.google.com/${expectedProject}` ||
    claims.aud !== expectedProject || !hasValidSubject || !hasValidTimes ||
    claims.email_verified !== true || claims.firebase?.tenant !== expectedTenant ||
    !hasCompletedMfa
  ) {
    return null;
  }

  return { project: expectedProject, tenant: expectedTenant, subject: claims.sub as string };
}
