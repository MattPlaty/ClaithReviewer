import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { documentParserOrigin, googleDocumentParser } from "../src/server/google-document-parser.ts";
import { processNextEvidence } from "../src/server/evidence-processing.ts";
import { googleEvidenceStorage, validEvidenceBucket } from "../src/server/evidence-storage.ts";
import { workloadToken } from "../src/server/google-workload-token.ts";
import { connectDatabase } from "../src/server/pg-database.ts";

const parserOrigin = documentParserOrigin(process.env.CLIATH_PARSER_ORIGIN);
const bucket = process.env.CLIATH_EVIDENCE_BUCKET;
const cloudSqlInstance = process.env.CLIATH_EVIDENCE_SQL_INSTANCE;
const cloudSqlUser = process.env.CLIATH_EVIDENCE_SQL_USER;

async function waitForProxy(proxy: ChildProcess) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline && proxy.pid && proxy.exitCode === null && proxy.signalCode === null) {
    const ready = await fetch("http://127.0.0.1:9090/readiness", { signal: AbortSignal.timeout(3000) })
      .then((response) => response.ok, () => false);
    if (ready) return;
    await delay(500);
  }
  throw new Error("cliath.evidence_processor_database_unavailable");
}

if (!parserOrigin || !bucket || !validEvidenceBucket(bucket) || !cloudSqlInstance || !cloudSqlUser ||
    !/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/.test(cloudSqlInstance) ||
    !/^[a-z0-9-]+@[a-z0-9-]+\.iam$/.test(cloudSqlUser)) {
  console.error("cliath.evidence_processor_configuration_missing");
  process.exitCode = 1;
} else {
  const proxy = spawn("/usr/local/bin/cloud-sql-proxy", [
    "--private-ip", "--auto-iam-authn", "--lazy-refresh", "--enable-builtin-metrics=false",
    "--address=127.0.0.1", "--port=5432", "--health-check", "--http-address=127.0.0.1", "--http-port=9090",
    cloudSqlInstance,
  ], { stdio: "ignore" });
  proxy.on("error", () => console.error("cliath.evidence_processor_proxy_error"));

  // The proxy encrypts the connection to Cloud SQL and supplies automatic IAM login.
  const { database, close } = connectDatabase(`postgresql://${encodeURIComponent(cloudSqlUser)}@127.0.0.1:5432/cliath`);
  try {
    await waitForProxy(proxy);
    const outcome = await processNextEvidence(database, googleEvidenceStorage(bucket, workloadToken()),
      googleDocumentParser(parserOrigin));
    console.log(JSON.stringify({ event: "cliath.evidence_processing_completed", outcome }));
  } catch {
    console.error("cliath.evidence_processor_failed");
    process.exitCode = 1;
  } finally {
    try {
      await close();
    } finally {
      proxy.kill("SIGTERM");
    }
  }
}
