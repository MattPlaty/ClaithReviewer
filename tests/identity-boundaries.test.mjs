import assert from "node:assert/strict";
import test from "node:test";
import { identityFromClaims } from "../src/server/identity.ts";
import { runtimeConfiguration, handleApplicationRequest } from "../src/server/runtime.ts";
import { workspaceApi } from "../src/components/workspace-api.ts";

test("verified claims still require correct tenancy, verified email and completed MFA", () => {
  const currentTime = 1800000000;
  const verifiedClaims = {
    iss: "https://securetoken.google.com/synthetic-project",
    aud: "synthetic-project",
    sub: "synthetic-subject",
    iat: currentTime - 10,
    exp: currentTime + 300,
    auth_time: currentTime - 20,
    email_verified: true,
    firebase: { tenant: "synthetic-tenant", sign_in_second_factor: "totp" },
  };

  assert.ok(identityFromClaims(verifiedClaims, "synthetic-project", "synthetic-tenant", currentTime));

  const invalidOverrides = [
    { aud: "another-project" },
    { iss: "https://example.invalid" },
    { exp: currentTime },
    { auth_time: currentTime + 10 },
    { email_verified: false },
    { firebase: { tenant: "synthetic-tenant" } },
    { firebase: { tenant: "another-tenant", sign_in_second_factor: "totp" } },
  ];

  for (const invalidOverride of invalidOverrides) {
    assert.equal(identityFromClaims({ ...verifiedClaims, ...invalidOverride },
      "synthetic-project", "synthetic-tenant", currentTime), null);
  }
});

test("incomplete runtime configuration denies access without a database or provider call", async () => {
  assert.equal(runtimeConfiguration({}), null);
  assert.equal(runtimeConfiguration({ CLIATH_API_ENABLED: "true" }), null);

  const originalSetting = process.env.CLIATH_API_ENABLED;
  process.env.CLIATH_API_ENABLED = "false";

  try {
    const response = await handleApplicationRequest(new Request("https://cliath.example/api/workspaces"));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "application_not_configured" });
  } finally {
    if (originalSetting === undefined) delete process.env.CLIATH_API_ENABLED;
    else process.env.CLIATH_API_ENABLED = originalSetting;
  }
});

test("workspace requests keep the IAP cookie and use a separate application token header", async (context) => {
  context.mock.method(globalThis, "fetch", async (path, request) => {
    assert.equal(path, "/api/account");
    assert.equal(request.credentials, "same-origin");
    assert.equal(request.redirect, "manual");
    assert.equal(request.headers.get("Authorization"), null);
    assert.equal(request.headers.get("X-Cliath-Authorization"), "Bearer synthetic-consultant");
    return Response.json({ role: "consultant" });
  });

  const request = workspaceApi({ getIdToken: async () => "synthetic-consultant" });
  assert.deepEqual(await request("account"), { role: "consultant" });
});

test("workspace requests give a clear message for an IAP text response", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response("Invalid IAP credentials", {
    status: 401,
    headers: { "X-Goog-IAP-Generated-Response": "true" },
  }));

  const request = workspaceApi({ getIdToken: async () => "synthetic-consultant" });
  await assert.rejects(request("account"), {
    message: "Reopen Cliath and sign in with your approved Google account.",
  });
});
