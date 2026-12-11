import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const standaloneDirectory = fileURLToPath(new URL("../.next/standalone/", import.meta.url));
const staticDirectory = fileURLToPath(new URL("../.next/static/", import.meta.url));
const standaloneStaticDirectory = fileURLToPath(new URL("../.next/standalone/.next/static/", import.meta.url));

async function findAvailablePort() {
  const reservationServer = createServer();
  reservationServer.listen(0, "127.0.0.1");
  await once(reservationServer, "listening");
  const port = reservationServer.address().port;
  await new Promise((resolve) => reservationServer.close(resolve));
  return port;
}

const port = await findAvailablePort();
const serviceOrigin = `http://127.0.0.1:${port}`;
await cp(staticDirectory, standaloneStaticDirectory, { recursive: true });
const serverProcess = spawn(process.execPath, ["server.js"], {
  cwd: standaloneDirectory,
  windowsHide: true,
  env: { ...process.env, CLIATH_API_ENABLED: "false", HOSTNAME: "127.0.0.1", PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
});

// Consume output without printing configuration or unrelated process details.
serverProcess.stdout.resume();
serverProcess.stderr.resume();

try {
  let serverReady = false;

  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`${serviceOrigin}/api/workspaces`, { signal: AbortSignal.timeout(1000) });
      serverReady = true;
      break;
    } catch {
      if (serverProcess.exitCode !== null) {
        throw new Error("The production API process exited before becoming ready.");
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  assert.equal(serverReady, true, "The production API did not become ready.");

  const page = await fetch(serviceOrigin, { signal: AbortSignal.timeout(3000) });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Sign in to Cliath/);
  assert.match(html, /Development sign-in is waiting for hosted configuration/);
  const styleUrl = html.match(/href="([^"]+\.css)"/)?.[1];
  assert.ok(styleUrl, "The sign-in page must include the built stylesheet.");
  assert.equal((await fetch(new URL(styleUrl, serviceOrigin), { signal: AbortSignal.timeout(3000) })).status, 200);

  const savedItemId = "11111111-1111-4111-8111-111111111111";
  const savedProject = `/projects/${savedItemId}`;
  const assessmentList = `${savedProject}/assessments`;
  const assessment = `${assessmentList}/${savedItemId}`;
  for (const path of [
    `/workspaces/${savedItemId}`, savedProject, `${savedProject}/evidence`, `${savedProject}/preparation`,
    `${savedProject}/search`, `${savedProject}/review`, `${savedProject}/reports`, `${savedProject}/knowledge`,
    `${savedProject}/usage`, `${savedProject}/evidence/${savedItemId}?excerpt=${savedItemId}`,
    assessmentList, assessment, `${assessment}/report`,
  ]) {
    const privatePage = await fetch(`${serviceOrigin}${path}`, { signal: AbortSignal.timeout(3000) });
    assert.equal(privatePage.status, 200, path);
    assert.match(await privatePage.text(), /Development sign-in is waiting for hosted configuration/, path);
  }

  const protectedRoutes = [
    "/api/account",
    "/api/workspaces",
    "/api/admin/consultants",
    "/api/projects/11111111-1111-1111-1111-111111111111/memory",
    `/api/projects/${savedItemId}/evidence-references`,
    `/api/projects/${savedItemId}/evidence`,
    `/api/projects/${savedItemId}/evidence/${savedItemId}/file`,
    `/api/projects/${savedItemId}/evidence/${savedItemId}/extracts/${savedItemId}`,
    `/api${savedProject}/usage?days=7`,
    `/api${savedProject}/questions`,
    `/api${savedProject}/questions/${savedItemId}`,
    `/api${assessmentList}`,
    `/api${assessment}`,
    `/api${assessment}/report`,
    `/api${assessment}/report/versions/${savedItemId}/file/pdf`,
  ];

  for (const route of protectedRoutes) {
    const response = await fetch(`${serviceOrigin}${route}`, { signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 503, route);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await response.json(), { error: "application_not_configured" });
  }

  const assessmentMutation = await fetch(`${serviceOrigin}/api${assessmentList}`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": savedItemId },
    body: "{}", signal: AbortSignal.timeout(2000),
  });
  assert.equal(assessmentMutation.status, 503);
  assert.deepEqual(await assessmentMutation.json(), { error: "application_not_configured" });

  const knowledge = await fetch(`${serviceOrigin}/api${savedProject}/knowledge`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: '{"scope":"library"}',
    signal: AbortSignal.timeout(2000),
  });
  assert.equal(knowledge.status, 503);
  assert.deepEqual(await knowledge.json(), { error: "application_not_configured" });

  const evidenceSearch = await fetch(`${serviceOrigin}/api${savedProject}/evidence/search`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: '{"query":"fictional maintenance"}',
    signal: AbortSignal.timeout(2000),
  });
  assert.equal(evidenceSearch.status, 503);
  assert.deepEqual(await evidenceSearch.json(), { error: "application_not_configured" });

  const question = await fetch(`${serviceOrigin}/api${savedProject}/questions`, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": savedItemId },
    body: '{"scope":"library","question":"How does the Cliath Guide use linked conditions?"}', signal: AbortSignal.timeout(2000),
  });
  assert.equal(question.status, 503);
  assert.deepEqual(await question.json(), { error: "application_not_configured" });

  console.log("PASS: sign-in loads at private page URLs and all checked production API routes fail closed.");
} finally {
  if (serverProcess.exitCode === null) {
    const serverExited = once(serverProcess, "exit");
    serverProcess.kill();
    await serverExited;
  }
}
