import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { canonicalCloudRunOrigin } from "./cloud-run-identity.ts";

const googleIssuers = ["https://accounts.google.com", "accounts.google.com"];
const googleSigningKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export function cloudRunCaller(origin: string, subject: string, signingKeys: JWTVerifyGetKey = googleSigningKeys) {
  const audience = canonicalCloudRunOrigin(origin);
  if (!audience || !/^\d{15,30}$/.test(subject)) throw new Error("cloud_run_caller_configuration_invalid");

  return async (request: Request): Promise<boolean> => {
    const authorization = request.headers.get("authorization");
    const token = authorization && authorization.length <= 8192 ? /^Bearer ([\w.-]+)$/i.exec(authorization)?.[1] : null;
    if (!token) return false;
    try {
      const { payload } = await jwtVerify(token, signingKeys, {
        issuer: googleIssuers, audience, subject, algorithms: ["RS256"],
        requiredClaims: ["iss", "aud", "sub", "iat", "exp"], maxTokenAge: "65 minutes", clockTolerance: 5,
      });
      return payload.aud === audience;
    } catch {
      return false;
    }
  };
}
