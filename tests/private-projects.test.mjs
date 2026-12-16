import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { generateKeyPair, SignJWT } from "jose";

import { withAccountContext } from "../src/server/access-context.ts";
import { importFramework } from "../src/server/framework-import.ts";
import { createClientWorkspace, listClientWorkspaces } from "../src/server/workspace-service.ts";
import { createProject, getProject, changeProjectState, setManualReviewReadiness } from "../src/server/project-service.ts";
import { appendProjectMessage, readProjectMemory } from "../src/server/project-memory.ts";
import { addEvidenceReference, listEvidenceReferences } from "../src/server/project-evidence-references.ts";
import {
  listConsultantUsage,
  setProjectAllowance,
  setConsultantState,
} from "../src/server/administration-service.ts";
import { createAgentTask, listAgentTasks } from "../src/server/agent-task-service.ts";
import { searchProjectEvidence } from "../src/server/project-retrieval.ts";
import { createApiRouter } from "../src/server/api-router.ts";
import { runSyntheticReview } from "../src/server/synthetic-review.ts";
import { runProjectAgentTask, runProjectAssessment } from "../src/server/assessment-worker.ts";
import { cloudRunCaller } from "../src/server/cloud-run-caller.ts";
import { googleAssessmentQueue } from "../src/server/assessment-cloud-tasks.ts";
import { cloudAssessmentAgent, cloudQuestionAgent } from "../src/server/assessment-agent-transport.ts";
import { assessmentService } from "../src/server/assessment-service.ts";
import { assessmentServiceConfiguration } from "../src/server/assessment-service-runtime.ts";
import { configuredAssessmentReservation } from "../src/server/agent-task-service.ts";
import { googleEvidenceStorage } from "../src/server/evidence-storage.ts";
import { evidenceHash } from "../src/server/evidence-content.ts";
import { googleDocumentParser } from "../src/server/google-document-parser.ts";
import { processNextEvidence } from "../src/server/evidence-processing.ts";
import { maximumTextEvidenceBytes } from "../src/domain/project-evidence.ts";
import { developmentAccounts, provisionDevelopmentFixtures } from "./fixtures/development-fixtures.ts";

// All identities and content are synthetic. Every query runs against the real
// migrations in disposable PostgreSQL, including SET ROLE and row policies.
const database = new PGlite({ extensions: { vector, pgcrypto } });
const administratorIdentity = {
  project: "synthetic-project",
  tenant: "synthetic-tenant",
  subject: "synthetic-administrator",
};

async function provisionTestAccount(role = "consultant", allowance = 2) {
  const accountId = randomUUID();
  const identity = { ...administratorIdentity, subject: accountId };

  await database.query(
    `INSERT INTO user_accounts (
       id, identity_project, identity_tenant, identity_subject,
       email, display_name, role, state, maximum_open_projects
     ) VALUES ($1, $2, $3, $4, $5, 'Synthetic account', $6, 'active', $7)`,
    [accountId, identity.project, identity.tenant, identity.subject,
      `${accountId}@example.invalid`, role, allowance],
  );

  return { accountId, identity };
}

async function provisionPrivateProject(allowance = 2) {
  const consultant = await provisionTestAccount("consultant", allowance);
  const workspace = await createClientWorkspace(database, consultant.identity, {
    clientName: "Synthetic client",
  });

  const project = await createProject(database, consultant.identity, workspace.id, {
    name: "Synthetic project",
    scopeDescription: "Synthetic evidence only",
  });

  return { ...consultant, workspace, project };
}

before(async () => {
  const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
  const migrationNames = (await readdir(migrationRoot))
    .filter((name) => /^\d/.test(name))
    .sort();

  // Install pgvector as fixture setup. Cloud SQL gives its built-in administrator
  // extension privileges without granting native PostgreSQL superuser access.
  await database.exec(`
    CREATE EXTENSION vector;
    CREATE ROLE cliath_migration_test NOLOGIN CREATEROLE CREATEDB;
    GRANT CREATE ON DATABASE postgres TO cliath_migration_test;
    GRANT USAGE, CREATE ON SCHEMA public TO cliath_migration_test;
    SET ROLE cliath_migration_test;
  `);

  for (const migrationName of migrationNames) {
    const migrationFile = new URL(`${migrationName}/migration.sql`, migrationRoot);
    await database.exec(await readFile(migrationFile, "utf8"));
  }

  await database.exec("RESET ROLE");

  const administrator = await provisionTestAccount("administrator", 0);
  administratorIdentity.subject = administrator.identity.subject;

  const frameworkDirectory = fileURLToPath(new URL("../framework/", import.meta.url));
  const framework = await importFramework(database, frameworkDirectory);

  await database.query(
    `INSERT INTO agent_template_releases (
       id, version, framework_release_id, knowledge_version, instructions, published_at
     ) VALUES ($1, 'synthetic-test-template', $2, 'synthetic-base',
       'Test assignment only; no model execution is configured.', now())`,
    [randomUUID(), framework.releaseId],
  );
});

after(async () => database.close());

test("consultants can create private client workspaces and distinct project agents", async () => {
  const firstConsultant = await provisionPrivateProject();
  const secondConsultant = await provisionPrivateProject();

  const ownWorkspaces = await listClientWorkspaces(database, firstConsultant.identity);
  assert.deepEqual(ownWorkspaces.map((workspace) => workspace.id), [firstConsultant.workspace.id]);

  await assert.rejects(
    getProject(database, firstConsultant.identity, secondConsultant.project.id),
    (error) => error.code === "resource_unavailable",
  );

  const secondProject = await createProject(database, firstConsultant.identity,
    firstConsultant.workspace.id, { name: "Another private project" });

  assert.notEqual(firstConsultant.project.projectAgentId, secondProject.projectAgentId);
});

test("the database hides private rows when identity or project context is missing", async () => {
  const consultant = await provisionPrivateProject();
  await appendProjectMessage(database, consultant.identity, consultant.project.id, "Private synthetic memory");

  await database.transaction(async (databaseTransaction) => {
    await databaseTransaction.exec("SET LOCAL ROLE cliath_application");
    const projects = await databaseTransaction.query("SELECT id FROM projects");
    const memories = await databaseTransaction.query("SELECT content FROM project_memory_entries");

    assert.equal(projects.rows.length, 0);
    assert.equal(memories.rows.length, 0);
  });

  await withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    const memories = await databaseTransaction.query("SELECT content FROM project_memory_entries");
    assert.equal(memories.rows.length, 0);
  });
});

test("project memory stays separate even for one consultant and one client", async () => {
  const consultant = await provisionPrivateProject();
  const secondProject = await createProject(database, consultant.identity,
    consultant.workspace.id, { name: "Second project" });

  const origin = "https://cliath.example";
  const memoryUrl = `${origin}/api/projects/${consultant.project.id}/memory`;
  const route = createApiRouter({ database, applicationOrigin: origin,
    verifyIdentity: async (token) => token === "consultant" ? consultant.identity : null });
  const headers = { Authorization: "Bearer consultant", Origin: origin, "Content-Type": "application/json" };
  const append = (content) => route(new Request(memoryUrl, { method: "POST", headers, body: JSON.stringify({ content }) }));

  const firstResponse = await append("PROJECT_A_CANARY");
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();
  await appendProjectMessage(database, consultant.identity, secondProject.id, "PROJECT_B_CANARY");
  const secondResponse = await append("PROJECT_A_SECOND_NOTE");
  assert.equal(secondResponse.status, 201);
  const second = await secondResponse.json();

  const firstMemory = await readProjectMemory(database, consultant.identity, consultant.project.id);
  assert.deepEqual(firstMemory.map((entry) => entry.content), ["PROJECT_A_CANARY", "PROJECT_A_SECOND_NOTE"]);

  // Deliberately omit the project WHERE clause: the database still filters it.
  await withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    const allVisibleMemory = await databaseTransaction.query("SELECT content FROM project_memory_entries ORDER BY sequence");
    assert.deepEqual(allVisibleMemory.rows, [{ content: "PROJECT_A_CANARY" }, { content: "PROJECT_A_SECOND_NOTE" }]);
  }, consultant.project.id);

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query(
      `INSERT INTO project_memory_entries (
         id, consultant_id, client_workspace_id, project_id, project_agent_id, kind, content
       ) VALUES ($1, $2, $3, $4, $5, 'consultant_message', 'Wrong project')`,
      [randomUUID(), consultant.accountId, consultant.workspace.id,
        secondProject.id, secondProject.projectAgentId],
    );
  }, consultant.project.id), /row-level security|Project is unavailable/);

  const memoryResponse = await route(new Request(memoryUrl, { headers }));
  assert.equal(memoryResponse.status, 200);
  assert.deepEqual((await memoryResponse.json()).entries, [first, second]);
  for (const note of [first, second]) {
    assert.deepEqual(Object.keys(note).sort(), ["content", "createdAt", "id", "kind"]);
    assert.equal(note.kind, "consultant_message");
    assert.ok(note.id && Number.isFinite(Date.parse(note.createdAt)));
  }
  const outsider = await provisionTestAccount();
  const outsideRoute = createApiRouter({ database, applicationOrigin: origin, verifyIdentity: async () => outsider.identity });
  assert.equal((await outsideRoute(new Request(memoryUrl, { headers }))).status, 404);
  assert.equal((await outsideRoute(new Request(memoryUrl, { method: "POST", headers,
    body: JSON.stringify({ content: "A fictional outsider note" }) }))).status, 404);
});

test("administrators manage allowances without private content access", async () => {
  const consultant = await provisionPrivateProject();
  await appendProjectMessage(database, consultant.identity, consultant.project.id, "SECRET_ADMIN_CANARY");

  await setProjectAllowance(database, administratorIdentity, consultant.accountId, 4);
  const overview = await listConsultantUsage(database, administratorIdentity);
  const consultantRow = overview.find((account) => account.id === consultant.accountId);

  assert.equal(consultantRow.maximumOpenProjects, 4);
  assert.equal(consultantRow.openProjectCount, 1);
  assert.equal(JSON.stringify(overview).includes("SECRET_ADMIN_CANARY"), false);
  assert.equal("clientName" in consultantRow, false);

  await withAccountContext(database, administratorIdentity, async (databaseTransaction) => {
    for (const privateTable of ["client_workspaces", "projects", "project_agents", "project_memory_entries"]) {
      const privateRecords = await databaseTransaction.query(`SELECT * FROM ${privateTable}`);
      assert.equal(privateRecords.rows.length, 0, privateTable);
    }

    const auditEvents = await databaseTransaction.query(
      "SELECT action FROM administration_events WHERE target_account_id = $1", [consultant.accountId],
    );
    assert.deepEqual(auditEvents.rows, [{ action: "project_allowance_changed" }]);
  }, consultant.project.id);

  await assert.rejects(
    setProjectAllowance(database, consultant.identity, consultant.accountId, 100),
    (error) => error.code === "administrator_access_required",
  );
});

test("open-project limits, closure and reopening preserve existing projects", async () => {
  const consultant = await provisionPrivateProject(1);

  await assert.rejects(
    createProject(database, consultant.identity, consultant.workspace.id, { name: "Over allowance" }),
    (error) => error.code === "project_allowance_exhausted",
  );

  const closedProject = await changeProjectState(database, consultant.identity,
    consultant.project.id, "closed", 1);
  assert.equal(closedProject.state, "closed");

  const newProject = await createProject(database, consultant.identity,
    consultant.workspace.id, { name: "Allowed after closure" });
  assert.ok(newProject.id);

  await assert.rejects(
    changeProjectState(database, consultant.identity, consultant.project.id, "open", 2),
    (error) => error.code === "project_allowance_exhausted",
  );

  await setProjectAllowance(database, administratorIdentity, consultant.accountId, 0);
  const retainedProject = await getProject(database, consultant.identity, newProject.id);
  assert.equal(retainedProject.state, "open");
});

test("an unassigned project rolls back its quota increment", async () => {
  const consultant = await provisionTestAccount("consultant", 1);
  const workspace = await createClientWorkspace(database, consultant.identity, { clientName: "Rollback test" });

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query(
      `INSERT INTO projects (id, consultant_id, client_workspace_id, name)
       VALUES ($1, $2, $3, 'Missing agent')`,
      [randomUUID(), consultant.accountId, workspace.id],
    );
  }), /requires its own assigned agent/);

  const overview = await listConsultantUsage(database, administratorIdentity);
  assert.equal(overview.find((account) => account.id === consultant.accountId).openProjectCount, 0);
});

test("manual preparation stays private and readable after a project closes", async () => {
  const consultant = await provisionPrivateProject();
  const anotherConsultant = await provisionTestAccount();
  const anotherProject = await createProject(database, consultant.identity, consultant.workspace.id,
    { name: "Different project" });
  const versionInput = {
    title: "Synthetic closure register",
    evidenceType: "Maintenance record",
    sourceReference: "Fictional site folder, page 1",
    note: "Check the post-work inspection.",
  };

  const reference = await addEvidenceReference(database, consultant.identity, consultant.project.id, versionInput);
  assert.equal(consultant.project.readyForManualReview, false);
  assert.deepEqual(await listEvidenceReferences(database, consultant.identity, consultant.project.id), [reference]);
  assert.deepEqual(await listEvidenceReferences(database, consultant.identity, anotherProject.id), []);
  await assert.rejects(listEvidenceReferences(database, anotherConsultant.identity, consultant.project.id),
    { code: "resource_unavailable" });
  await assert.rejects(listEvidenceReferences(database, administratorIdentity, consultant.project.id),
    { code: "consultant_access_required" });
  await withAccountContext(database, consultant.identity, async (transaction) => {
    const privateRows = await transaction.query("SELECT id FROM project_evidence_references");
    assert.deepEqual(privateRows.rows, []);
  });
  await assert.rejects(database.transaction(async (transaction) => {
    await transaction.query("SET LOCAL ROLE cliath_worker");
    await transaction.query("SELECT id FROM project_evidence_references");
  }), /permission denied/);

  await assert.rejects(createAgentTask(database, consultant.identity, consultant.project.id, randomUUID(),
    { taskType: "evidence_review", evidenceVersionIds: [reference.id] }, { tokens: "100", costGbp: "0.100000" }),
    /Selected evidence is unavailable/);

  const readyProject = await setManualReviewReadiness(database, consultant.identity, consultant.project.id, true, 1);
  assert.equal(readyProject.readyForManualReview, true);
  await assert.rejects(setManualReviewReadiness(database, consultant.identity, consultant.project.id, false, 1),
    { code: "stale_project_version" });
  await assert.rejects(setManualReviewReadiness(database, anotherConsultant.identity, consultant.project.id, false, 2),
    { code: "resource_unavailable" });

  await changeProjectState(database, consultant.identity, consultant.project.id, "closed", readyProject.recordVersion);
  const closedProject = await getProject(database, consultant.identity, consultant.project.id);
  assert.equal(closedProject.readyForManualReview, true);
  assert.deepEqual(await listEvidenceReferences(database, consultant.identity, consultant.project.id), [reference]);
  await assert.rejects(addEvidenceReference(database, consultant.identity, consultant.project.id, versionInput),
    { code: "project_not_open" });
  await assert.rejects(setManualReviewReadiness(database, consultant.identity, consultant.project.id, false, closedProject.recordVersion),
    { code: "project_not_open" });
});

test("suspension revokes service access and stale project updates fail", async () => {
  const consultant = await provisionPrivateProject();

  await changeProjectState(database, consultant.identity, consultant.project.id, "closed", 1);
  await assert.rejects(
    changeProjectState(database, consultant.identity, consultant.project.id, "open", 1),
    (error) => error.code === "stale_project_version",
  );

  await setConsultantState(database, administratorIdentity, consultant.accountId, "suspended");
  await assert.rejects(
    listClientWorkspaces(database, consultant.identity),
    (error) => error.code === "account_unavailable",
  );
});

test("runtime roles cannot alter private history or their own allowance", async () => {
  const consultant = await provisionPrivateProject();
  await appendProjectMessage(database, consultant.identity, consultant.project.id, "Immutable synthetic message");

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query("UPDATE user_accounts SET maximum_open_projects = 999 WHERE id = $1",
      [consultant.accountId]);
  }), /permission denied/);

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query("UPDATE project_memory_entries SET content = 'Rewritten'");
  }, consultant.project.id), /permission denied/);

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query(
      `INSERT INTO project_memory_entries (
         id, consultant_id, client_workspace_id, project_id, project_agent_id, kind, content
       ) VALUES ($1, $2, $3, $4, $5, 'agent_message', 'Forged agent response')`,
      [randomUUID(), consultant.accountId, consultant.workspace.id,
        consultant.project.id, consultant.project.projectAgentId],
    );
  }, consultant.project.id), /row-level security/);
});

test("runtime role attributes do not permit row-security bypass or administration", async () => {
  const runtimeRoles = await database.query(
    `SELECT rolname, rolsuper, rolreplication, rolbypassrls,
            rolcreaterole, rolcreatedb, rolcanlogin, rolinherit
     FROM pg_roles WHERE rolname IN ('cliath_application', 'cliath_worker')`,
  );

  assert.equal(runtimeRoles.rows.length, 2);

  for (const runtimeRole of runtimeRoles.rows) {
    assert.equal(runtimeRole.rolsuper, false);
    assert.equal(runtimeRole.rolreplication, false);
    assert.equal(runtimeRole.rolbypassrls, false);
    assert.equal(runtimeRole.rolcreaterole, false);
    assert.equal(runtimeRole.rolcreatedb, false);
    assert.equal(runtimeRole.rolcanlogin, false);
    assert.equal(runtimeRole.rolinherit, false);
  }

  const projectTable = await database.query(
    "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'projects'",
  );
  assert.deepEqual(projectTable.rows, [{ tableowner: "cliath_migration_test" }]);
});

test("the migration rejects an existing runtime role that bypasses row security", async () => {
  const unsafeRoleDatabase = new PGlite();

  try {
    await unsafeRoleDatabase.exec(`
      CREATE ROLE cliath_application NOLOGIN BYPASSRLS;
      CREATE ROLE cliath_migration_test NOLOGIN CREATEROLE CREATEDB;
      GRANT cliath_application TO cliath_migration_test WITH ADMIN OPTION;
      SET ROLE cliath_migration_test;
    `);

    const roleMigration = await readFile(new URL(
      "../prisma/migrations/202612010003_access_boundaries/migration.sql", import.meta.url,
    ), "utf8");

    await assert.rejects(unsafeRoleDatabase.exec(roleMigration), {
      code: "42501",
      message: "Cliath runtime roles require SUPERUSER, REPLICATION, and BYPASSRLS to be disabled",
    });
    await unsafeRoleDatabase.exec("ROLLBACK");

    const workerRole = await unsafeRoleDatabase.query(
      "SELECT rolname FROM pg_roles WHERE rolname = 'cliath_worker'",
    );
    assert.deepEqual(workerRole.rows, []);
  } finally {
    await unsafeRoleDatabase.close();
  }
});

test("the new migration refuses an existing legacy database without changing its records", async () => {
  const legacyDatabase = new PGlite({ extensions: { vector } });

  try {
    await legacyDatabase.exec("CREATE TABLE deployments (marker integer); INSERT INTO deployments VALUES (7)");
    const initialMigration = await readFile(new URL(
      "../prisma/migrations/202612010001_extensions/migration.sql", import.meta.url,
    ), "utf8");

    await assert.rejects(legacyDatabase.exec(initialMigration), /legacy data requires a reviewed migration/);
    await legacyDatabase.exec("ROLLBACK");
    const preservedRecord = await legacyDatabase.query("SELECT marker FROM deployments");
    assert.deepEqual(preservedRecord.rows, [{ marker: 7 }]);
  } finally {
    await legacyDatabase.close();
  }
});

test("competing project openings respect the allowance and assign exactly one agent", async () => {
  const consultant = await provisionTestAccount("consultant", 1);
  const workspace = await createClientWorkspace(database, consultant.identity, { clientName: "Competing openings" });

  const outcomes = await Promise.allSettled([
    createProject(database, consultant.identity, workspace.id, { name: "First request" }),
    createProject(database, consultant.identity, workspace.id, { name: "Second request" }),
  ]);

  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  const rejectedRequest = outcomes.find((outcome) => outcome.status === "rejected");
  assert.equal(rejectedRequest.reason.code, "project_allowance_exhausted");
});

test("tasks pin their assigned agent and retries create one reservation", async () => {
  const consultant = await provisionPrivateProject();
  const idempotencyKey = randomUUID();
  const request = { taskType: "project_question", question: "What evidence should be examined?" };
  const reservation = { tokens: "1000", costGbp: "0.250000" };

  const firstTask = await createAgentTask(database, consultant.identity,
    consultant.project.id, idempotencyKey, request, reservation);
  const repeatedTask = await createAgentTask(database, consultant.identity,
    consultant.project.id, idempotencyKey, request, reservation);

  assert.equal(firstTask.state, "pending_dispatch");
  assert.equal(firstTask.id, repeatedTask.id);
  assert.equal(repeatedTask.created, false);

  const storedUsage = await database.query("SELECT count(*)::int AS count FROM usage_events WHERE task_id = $1",
    [firstTask.id]);
  assert.equal(storedUsage.rows[0].count, 1);

  await assert.rejects(createAgentTask(database, consultant.identity, consultant.project.id,
    idempotencyKey, { ...request, question: "Different work" }, reservation),
  (error) => error.code === "idempotency_conflict");

  const otherProject = await createProject(database, consultant.identity,
    consultant.workspace.id, { name: "Other agent assignment" });

  await assert.rejects(withAccountContext(database, consultant.identity, async (databaseTransaction) => {
    await databaseTransaction.query(
      `INSERT INTO agent_tasks (
         id, consultant_id, client_workspace_id, project_id,
         project_agent_id, idempotency_key, task_type, input
       ) VALUES ($1, $2, $3, $4, $5, $6, 'project_question', '{"question":"Wrong agent"}')`,
      [randomUUID(), consultant.accountId, consultant.workspace.id,
        consultant.project.id, otherProject.projectAgentId, randomUUID()],
    );
  }, consultant.project.id), /foreign key/);

  assert.equal((await listAgentTasks(database, consultant.identity, otherProject.id)).length, 0);
});

async function storeSyntheticEvidence(consultant, project, content, documentId = randomUUID(), version = 1) {
  const evidenceId = randomUUID();
  const embedding = `[${[1, ...Array(767).fill(0)].join(",")}]`;

  await database.query(
    `INSERT INTO evidence_versions (
       id, consultant_id, client_workspace_id, project_id, document_id, version,
       title, media_type, byte_size, source_sha256,
       storage_bucket, storage_object, storage_generation, state
     ) VALUES ($1, $2, $3, $4, $5, $6, 'Synthetic evidence', 'text/plain', 10,
       $7, 'synthetic-private-bucket', $8, '1', 'ready')`,
    [evidenceId, consultant.accountId, consultant.workspace.id, project.id,
      documentId, version, "a".repeat(64), `synthetic/${evidenceId}`],
  );

  await database.query(
    `INSERT INTO retrieval_chunks (
       id, consultant_id, client_workspace_id, project_id, evidence_version_id,
       source_anchor, content, embedding_model, embedding_version, embedding
     ) VALUES ($1, $2, $3, $4, $5, 'page:1', $6, 'synthetic-model', 'v1', $7::vector)`,
    [randomUUID(), consultant.accountId, consultant.workspace.id,
      project.id, evidenceId, content, embedding],
  );

  return { documentId, evidenceId, embedding: [1, ...Array(767).fill(0)] };
}

function assessmentDraft(packet) {
  const requirement = packet.requirements.find((entry) => entry.id === "O03");
  const standard = packet.assessment.standards[0] ?? "Cliath Guide";
  const proposal = { applicability: "applicable", requiredOutcomeUnmet: true, materialUnknown: true,
    unresolvedContradiction: false, localOutcome: "demonstrated", proposedIntegratedOutcome: "demonstrated",
    conditions: requirement.conditions.map((condition) => ({ id: condition.id, applicability: "applicable",
      materiality: "material", outcome: "satisfied" })) };
  return { schemaVersion: 2, mode: packet.assessment.mode, summary: "Synthetic assessment draft.", limitations: [],
    documents: packet.sources.map((source) => ({ evidenceVersionId: source.evidenceVersionId, sha256: source.sha256,
      documentType: "Work order", controlStatus: "Revision recorded", readability: "readable", limitations: [] })),
    findings: packet.sources.map((source) => ({
      title: "Maintenance verification", standard, criterionReference: "O03", criterionBasis: "framework",
      applicability: "The selected work order records the maintenance activity.", verification: "Check the signed test result.",
      interpretation: "A closure is recorded without an outcome test.", action: "Request the missing test summary.",
      evidenceRole: "implementation", evidenceStatus: "partial", evidenceLimitations: ["The test result is not included."], proposal,
      citations: [{ evidenceVersionId: source.evidenceVersionId, sourceAnchor: source.extracts[0].anchor }],
    })),
  };
}

test("private Cloud Tasks dispatch recovers lost acknowledgements without repeating a provider run", async () => {
  const owner = await provisionPrivateProject();
  const otherProject = await createProject(database, owner.identity, owner.workspace.id, { name: "Outside selected agent context" });
  const selected = await storeSyntheticEvidence(owner, owner.project, "Fictional maintenance record for the authorised project.");
  const outside = await storeSyntheticEvidence(owner, otherProject, "Unselected confidential fixture.");
  const original = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId], assessment: { mode: "baseline",
      title: "Dispatch delivery exercise", scope: "Work order only", audience: "internal", standards: ["Cliath Guide"] },
  }, { tokens: "15000", costGbp: "0.20" });

  const dispatchOrigin = "https://cliath-dispatch-a1.europe-west2.run.app";
  const workerOrigin = "https://cliath-worker-a1.europe-west2.run.app";
  const providerOrigin = "https://cliath-agent-a1.europe-west2.run.app";
  const schedulerSubject = "101010101010101010101";
  const tasksSubject = "102020202020202020202";
  const workerSubject = "103030303030303030303";
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicSigningKey = async () => publicKey;
  async function identity(subject, audience, expired = false) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setIssuer("https://accounts.google.com")
      .setSubject(subject).setAudience(audience).setIssuedAt(now - (expired ? 100 : 0))
      .setExpirationTime(now + (expired ? -60 : 600)).sign(privateKey);
  }

  const delivered = [];
  const queue = "projects/conductor-482512/locations/europe-west2/queues/cliath-assessments";
  const enqueue = googleAssessmentQueue({ queue, workerOrigin,
    invocationAccount: "cliath-task-invoker@conductor-482512.iam.gserviceaccount.com" }, async () => "fictional-access-token",
  async (address, options) => {
    assert.equal(address.href, `https://cloudtasks.googleapis.com/v2/${queue}/tasks`);
    assert.equal(options.headers.Authorization, "Bearer fictional-access-token");
    assert.equal(options.redirect, "error");
    const { task } = JSON.parse(options.body);
    assert.equal(task.httpRequest.url, `${workerOrigin}/internal/tasks/v2`);
    assert.deepEqual(task.httpRequest.oidcToken, {
      audience: workerOrigin, serviceAccountEmail: "cliath-task-invoker@conductor-482512.iam.gserviceaccount.com",
    });
    assert.deepEqual(JSON.parse(Buffer.from(task.httpRequest.body, "base64")), { taskId: original.id });
    delivered.push(task);
    if (delivered.length === 1) throw new Error("Fictional Cloud Tasks response lost after acceptance");
    return Response.json({ error: { status: "ALREADY_EXISTS" } }, { status: 409 });
  });

  const dispatch = assessmentService({ mode: "dispatch", database, enqueue,
    verifyCaller: cloudRunCaller(dispatchOrigin, schedulerSubject, publicSigningKey) });
  const dispatchToken = await identity(schedulerSubject, dispatchOrigin);
  function tick(token) {
    return dispatch(new Request(`${dispatchOrigin}/internal/assessment-dispatch`, { method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  }
  assert.equal((await tick()).status, 401);
  assert.equal((await tick(await identity(tasksSubject, dispatchOrigin))).status, 401);
  assert.equal(delivered.length, 0);
  assert.equal((await tick(dispatchToken)).status, 204);
  let savedRun = (await database.query("SELECT dispatch_retry_count, last_enqueued_at FROM assessment_task_runs WHERE task_id = $1", [original.id])).rows[0];
  assert.equal(savedRun.dispatch_retry_count, 1);
  assert.equal(savedRun.last_enqueued_at, null);
  await database.query("UPDATE assessment_task_runs SET dispatch_due_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [original.id]);
  assert.equal((await tick(dispatchToken)).status, 204);
  assert.equal(delivered[0].name, delivered[1].name);
  assert.equal((await database.query("SELECT state FROM agent_tasks WHERE id = $1", [original.id])).rows[0].state, "queued");

  // If a previously confirmed queue delivery disappears, reconciliation uses
  // a fresh Cloud Tasks name while preserving the same assessment task ID.
  await database.query("UPDATE assessment_task_runs SET dispatch_due_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [original.id]);
  assert.equal((await tick(dispatchToken)).status, 204);
  assert.notEqual(delivered[1].name, delivered[2].name);

  const adapterToken = await identity(workerSubject, providerOrigin);
  const providerReceipts = new Map();
  let providerCalls = 0;
  const verifyWorker = cloudRunCaller(providerOrigin, workerSubject, publicSigningKey);
  const adapter = cloudAssessmentAgent(providerOrigin, async (address, options) => {
    if (address.hostname === "metadata.google.internal") {
      assert.equal(address.searchParams.get("audience"), providerOrigin);
      return new Response(adapterToken, { headers: { "Metadata-Flavor": "Google" } });
    }
    assert.equal(address.href, `${providerOrigin}/internal/assessments/v2`);
    assert.equal(await verifyWorker(new Request(address, options)), true);
    assert.equal(options.redirect, "error");
    const packet = JSON.parse(options.body);
    const key = options.headers["Idempotency-Key"];
    assert.equal(key, packet.taskId);
    assert.equal(key, original.id);
    assert.deepEqual(packet.sources.map((source) => source.evidenceVersionId), [selected.evidenceId]);
    assert.ok(!options.body.includes(outside.evidenceId));
    providerCalls += 1;
    if (!providerReceipts.has(key)) {
      providerReceipts.set(key, { taskId: key, draft: assessmentDraft(packet), usage: {
        tokens: "200", costGbp: "0.002", modelId: "example/test-model", inputTokens: "140", outputTokens: "60",
        cachedInputTokens: "80", reasoningTokens: "12",
      } });
      throw new Error("Fictional adapter response lost after provider completed");
    }
    return Response.json(providerReceipts.get(key));
  });

  const worker = assessmentService({ mode: "worker", database, executeAgent: adapter,
    verifyCaller: cloudRunCaller(workerOrigin, tasksSubject, publicSigningKey) });
  const validToken = await identity(tasksSubject, workerOrigin);
  function handle(token, body = { taskId: original.id }) {
    return worker(new Request(delivered[0].httpRequest.url, { method: "POST", body: JSON.stringify(body), headers: {
      "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), "X-CloudTasks-TaskName": "fictional-delivery",
    } }));
  }
  assert.equal((await handle()).status, 401);
  assert.equal((await handle(await identity(tasksSubject, dispatchOrigin))).status, 401);
  assert.equal((await handle(await identity(tasksSubject, workerOrigin, true))).status, 401);
  assert.equal((await handle(validToken, { taskId: original.id, projectId: otherProject.id })).status, 400);
  assert.equal(providerCalls, 0);
  assert.equal((await handle(validToken)).status, 503);
  assert.equal((await handle(validToken)).status, 503);
  assert.equal(providerCalls, 1);
  await database.query("UPDATE assessment_task_runs SET expires_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [original.id]);
  assert.equal((await handle(validToken)).status, 204);
  assert.equal((await handle(validToken)).status, 204);
  assert.equal(providerCalls, 2);
  assert.equal(providerReceipts.size, 1);

  const saved = await database.query("SELECT id FROM project_assessments WHERE task_id = $1", [original.id]);
  assert.equal(saved.rows.length, 1);
  const consumed = await database.query(`SELECT tokens::text, model_id, input_tokens::text, output_tokens::text,
      cached_input_tokens::text, reasoning_tokens::text FROM usage_events WHERE task_id = $1 AND kind = 'consumed'`, [original.id]);
  assert.deepEqual(consumed.rows, [{ tokens: "200", model_id: "example/test-model", input_tokens: "140",
    output_tokens: "60", cached_input_tokens: "80", reasoning_tokens: "12" }]);
  savedRun = (await database.query("SELECT finished_at FROM assessment_task_runs WHERE task_id = $1", [original.id])).rows[0];
  assert.ok(savedRun.finished_at);
  assert.equal((await tick(dispatchToken)).status, 204);
  assert.equal(delivered.length, 3);

  await assert.rejects(database.transaction(async (transaction) => {
    await transaction.query("SET LOCAL ROLE cliath_assessment_dispatcher");
    await transaction.query("SELECT * FROM retrieval_chunks");
  }), /permission denied/u);
});

test("project usage reconciles recorded receipts, calendar periods and current file states without exposing another project", async () => {
  const owner = await provisionPrivateProject();
  const outsider = await provisionPrivateProject();
  const otherProject = await createProject(database, owner.identity, owner.workspace.id, { name: "Outside usage project" });
  const selected = await storeSyntheticEvidence(owner, owner.project, "Usage source for assessment");
  const unselected = await storeSyntheticEvidence(owner, owner.project, "Unlisted file data");
  const superseding = await storeSyntheticEvidence(owner, owner.project, "Latest version", unselected.documentId, 2);
  await database.query("UPDATE evidence_versions SET state = 'withdrawn' WHERE id = $1", [superseding.evidenceId]);
  const outside = await storeSyntheticEvidence(owner, otherProject, "Other project file data");
  const reserve = { tokens: "1000", costGbp: "0.2" };
  const measured = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId], assessment: { mode: "baseline",
      title: "Unlisted assessment title", scope: "Unlisted scope", audience: "internal", standards: ["Cliath Guide"] },
  }, reserve);
  const workerUsage = { tokens: "200", costGbp: "0.000123", modelId: "example/test-model", inputTokens: "120",
    outputTokens: "80", cachedInputTokens: "999", reasoningTokens: "0" };
  assert.equal((await runProjectAssessment(database, measured.id, async (packet) => ({
    draft: assessmentDraft(packet), usage: workerUsage,
  }))).status, "succeeded");
  const older = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId],
  }, reserve);
  await runSyntheticReview(database, { consultantId: owner.accountId, projectId: owner.project.id, taskId: older.id });
  await database.query(
    `INSERT INTO usage_events (id, consultant_id, project_id, task_id, event_key, kind, tokens, cost_gbp, occurred_at)
     VALUES ($1, $2, $3, $4, 'historical-use', 'consumed', 35, 0.004321, CURRENT_TIMESTAMP - interval '8 days')`,
    [randomUUID(), owner.accountId, owner.project.id, older.id],
  );
  await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId],
  }, reserve);
  await createAgentTask(database, owner.identity, otherProject.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [outside.evidenceId],
  }, { tokens: "7000", costGbp: "0.9" });

  const identities = { owner: owner.identity, outsider: outsider.identity, admin: administratorIdentity };
  const origin = "https://cliath.example";
  const route = createApiRouter({ database, applicationOrigin: origin, verifyIdentity: async (token) => identities[token] ?? null });
  const send = (projectId, days, actor = "owner") => route(new Request(`${origin}/api/projects/${projectId}/usage?days=${days}`,
    { headers: { Authorization: `Bearer ${actor}` } }));
  const weekResponse = await send(owner.project.id, 7);
  assert.equal(weekResponse.status, 200);
  const week = await weekResponse.json();
  assert.equal(week.days, 7);
  assert.equal((Date.parse(week.toDate) - Date.parse(week.fromDate)) / 86400000, 6);
  assert.deepEqual(week.totals, { receipts: 1, tokens: "200", costGbp: "0.000123", inputTokens: "120", outputTokens: "80",
    cachedInputTokens: null, reasoningTokens: "0" });
  assert.deepEqual(week.heldReservations, { tasks: 1, tokens: "1000", costGbp: "0.200000" });
  assert.deepEqual(week.evidence.sort((left, right) => left.state.localeCompare(right.state)), [
    { state: "ready", count: 1 }, { state: "withdrawn", count: 1 },
  ]);
  assert.deepEqual(week.daily, [{ date: week.toDate, tokens: "200" }]);
  assert.equal(week.byModel[0].modelId, "example/test-model");
  assert.equal(week.byWorkflow.find((row) => row.workflow === "baseline").requests, 1);
  assert.equal(week.recent[0].state, "succeeded");
  assert.doesNotMatch(JSON.stringify(week), /Unlisted|Other project|synthetic-private-bucket/i);
  const month = await (await send(owner.project.id, 30)).json();
  assert.equal(month.totals.tokens, "235");
  assert.equal(month.totals.costGbp, "0.004444");
  assert.equal(month.byModel.find((row) => row.modelId === null).inputTokens, null);
  const other = await (await send(otherProject.id, 30)).json();
  assert.equal(other.heldReservations.tokens, "7000");
  assert.equal(other.totals.tokens, "0");
  assert.equal((await send(owner.project.id, 7, "outsider")).status, 404);
  assert.equal((await send(owner.project.id, 7, "admin")).status, 403);
  assert.equal((await send(owner.project.id, 8)).status, 400);
});

test("private model questions preserve scope, cite exact records and settle delayed provider replies once", async () => {
  const owner = await provisionPrivateProject();
  const outsider = await provisionPrivateProject();
  const sibling = await createProject(database, owner.identity, owner.workspace.id, { name: "Another question project" });
  const selected = await storeSyntheticEvidence(owner, owner.project, "Authorised passage states that the inspection was signed off.");
  await storeSyntheticEvidence(owner, owner.project, "Unselected secret work order.");
  await storeSyntheticEvidence(owner, sibling, "Sibling secret work order.");
  const original = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId],
  }, { tokens: "1000", costGbp: "0.10" });
  await runSyntheticReview(database, { consultantId: owner.accountId, projectId: owner.project.id, taskId: original.id });

  const site = "https://cliath.example";
  const identities = { owner: owner.identity, outsider: outsider.identity, admin: administratorIdentity };
  const api = createApiRouter({ database, applicationOrigin: site, verifyIdentity: async (token) => identities[token] ?? null,
    questionReservation: { tokens: "1000", costGbp: "0.20" } });
  function request(path, { body, actor = "owner", key } = {}) {
    return api(new Request(`${site}/api/${path}`, { method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${actor}`, "Content-Type": "application/json", Origin: site,
        ...(key ? { "Idempotency-Key": key } : {}) }, body: body && JSON.stringify(body) }));
  }
  const projectPath = `projects/${owner.project.id}`;
  const collection = `${projectPath}/questions`;
  const [{ id: assessmentId }] = (await (await request(`${projectPath}/assessments`)).json()).assessments;
  const assessmentPath = `${projectPath}/assessments/${assessmentId}`;
  const { findings: [finding] } = await (await request(assessmentPath)).json();
  const reviewPath = `${assessmentPath}/findings/${finding.id}/review`;
  assert.equal((await request(reviewPath, { body: { decision: "accepted", previousRevision: 0, reviewDate: "2026-12-09" } })).status, 201);
  const reportPath = `${assessmentPath}/report`;
  const report = await (await request(reportPath, { body: { previousVersion: 0 } })).json();
  assert.equal(report.version, 1);

  const question = { scope: "assessment", assessmentId, question: "Who reviewed finding F-001 and what source supports it?" };
  const key = randomUUID();
  const first = await request(collection, { body: question, key });
  assert.equal(first.status, 202);
  const task = await first.json();
  const replay = await request(collection, { body: question, key });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, task.id);
  assert.equal((await request(collection, { body: { ...question, question: "Can you review a different work order?" }, key })).status, 409);
  assert.equal((await request(`projects/${sibling.id}/questions`, { body: question, key: randomUUID() })).status, 409);
  assert.equal((await request(collection, { body: question, key: randomUUID(), actor: "admin" })).status, 403);
  assert.equal((await request(`${collection}/${task.id}`, { actor: "outsider" })).status, 404);
  assert.equal((await request(`${collection}/${task.id}`, { actor: "admin" })).status, 403);

  // The original evidence worker stays unable to inspect raw reviewer or report rows.
  await assert.rejects(database.transaction(async (transaction) => {
    await transaction.query("SET LOCAL ROLE cliath_worker");
    const absent = await transaction.query("SELECT * FROM cliath_question_source_reviews($1, $2)", [task.id, randomUUID()]);
    assert.equal(absent.rows.length, 0);
    await transaction.query("SELECT * FROM assessment_report_versions");
  }), /permission denied/u);

  const adapterOrigin = "https://cliath-agent-review.europe-west2.run.app";
  const metering = { tokens: "125", costGbp: "0.003400", modelId: "example/reasoning-model" };
  let recordedRequest;
  let calls = 0;
  const adapter = cloudQuestionAgent(adapterOrigin, async (url, options) => {
    if (url.hostname === "metadata.google.internal") {
      assert.equal(url.searchParams.get("audience"), adapterOrigin);
      return new Response("synthetic.identity.token", { headers: { "Metadata-Flavor": "Google" } });
    }
    assert.equal(url.href, `${adapterOrigin}/internal/questions/v1`);
    assert.equal(options.headers.Authorization, "Bearer synthetic.identity.token");
    assert.equal(options.headers["Idempotency-Key"], task.id);
    const packet = JSON.parse(options.body);
    assert.equal(packet.question, question.question);
    assert.equal(packet.scope, "assessment");
    const source = packet.sources.find((entry) => entry.text.includes("Authorised passage"));
    assert.ok(source);
    assert.match(options.body, /Synthetic account.*2026-12-09/);
    assert.doesNotMatch(options.body, /Unselected secret|Sibling secret/);
    calls += 1;
    if (!recordedRequest) {
      recordedRequest = options.body;
      throw new Error("Simulated delivery lost after the provider generated its answer");
    }
    assert.equal(recordedRequest, options.body);
    return Response.json({ taskId: packet.taskId, usage: metering,
      answer: { status: "answered", sections: [{ text: "The inspection was signed off.", sourceIds: [source.id] }] } });
  });
  const assessmentOnly = async () => assert.fail("A question must use the question adapter route");
  await assert.rejects(runProjectAgentTask(database, task.id, assessmentOnly, adapter), /Simulated delivery lost/);
  await database.query("UPDATE assessment_task_runs SET expires_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [task.id]);
  assert.equal((await runProjectAgentTask(database, task.id, assessmentOnly, adapter)).status, "succeeded");
  assert.equal((await runProjectAgentTask(database, task.id, assessmentOnly, adapter)).status, "succeeded");
  assert.equal(calls, 2);
  const completed = await (await request(`${collection}/${task.id}`)).json();
  assert.equal(completed.answer.status, "answered");
  assert.equal(completed.answer.sections[0].text, "The inspection was signed off.");
  assert.match(completed.answer.sections[0].sources[0].href, new RegExp(`#source-${finding.id}-`));
  const usage = await (await request(`${projectPath}/usage`)).json();
  assert.equal(usage.totals.receipts, 1);
  assert.equal(usage.totals.tokens, metering.tokens);
  assert.equal(usage.byWorkflow.find((item) => item.workflow === "project-question").tokens, metering.tokens);
  const run = await database.query("SELECT finished_at FROM assessment_task_runs WHERE task_id = $1", [task.id]);
  assert.ok(run.rows[0].finished_at);

  const library = await (await request(collection, { body: { scope: "library", question: "What is Cliath Guide?" }, key: randomUUID() })).json();
  assert.equal((await runProjectAgentTask(database, library.id, assessmentOnly, async (packet) => {
    assert.equal(packet.scope, "library");
    assert.ok(packet.sources.some((source) => source.title.includes("Cliath Guide")));
    assert.doesNotMatch(JSON.stringify(packet), /Authorised passage|Unselected secret|Sibling secret|Synthetic account/);
    return { answer: { status: "answered", sections: [{ text: "Use the FM management system guidance.", sourceIds: ["S1"] }] } };
  })).status, "succeeded");
  const listedLibrary = await (await request(collection)).json();
  assert.deepEqual(listedLibrary.questions.map((item) => item.id), [library.id]);
  const listedCase = await (await request(`${collection}?assessmentId=${assessmentId}`)).json();
  assert.deepEqual(listedCase.questions.map((item) => item.id), [task.id]);

  const forged = await (await request(collection, { body: question, key: randomUUID() })).json();
  assert.equal((await runProjectAgentTask(database, forged.id, assessmentOnly, async () => ({ answer: {
    status: "answered", sections: [{ text: "Invented citation.", sourceIds: ["S99"] }],
  } }))).status, "failed");
  assert.equal((await (await request(`${collection}/${forged.id}`)).json()).answer, null);

  const pending = await (await request(collection, { body: { ...question, question: "What does the report's introductions section say?" }, key: randomUUID() })).json();
  assert.equal((await runProjectAgentTask(database, pending.id, assessmentOnly, async (packet) => {
    const reportSource = packet.sources.find((source) => source.title === "Introductions");
    assert.ok(reportSource);
    assert.equal((await request(reviewPath, { body: { decision: "rejected", note: "Check the sign-off.", previousRevision: 1, reviewDate: "2026-12-09" } })).status, 201);
    return { usage: metering, answer: { status: "answered", sections: [{ text: "Superseded answer.", sourceIds: [reportSource.id] }] } };
  })).status, "cancelled");
  for (const id of [task.id, pending.id]) {
    const obsolete = await (await request(`${collection}/${id}`)).json();
    assert.equal(obsolete.sourcesChanged, true);
    assert.equal(obsolete.answer, null);
  }
  const unknown = await (await request(collection, { body: { scope: "library", question: "Where is Neptune?" }, key: randomUUID() })).json();
  assert.equal((await runProjectAgentTask(database, unknown.id, assessmentOnly, assessmentOnly)).status, "succeeded");
  assert.equal((await (await request(`${collection}/${unknown.id}`)).json()).answer.status, "insufficient_sources");
  await storeSyntheticEvidence(owner, owner.project, "Replacement evidence", selected.documentId, 2);
  assert.equal((await request(collection, { body: question, key: randomUUID() })).status, 409);
  const conformity = await request(collection, { body: { scope: "library", question: "Does our site comply with Cliath Guide?" }, key: randomUUID() });
  assert.equal(conformity.status, 202);
  const conformityQuestion = await conformity.json();
  assert.equal((await runProjectAgentTask(database, conformityQuestion.id, assessmentOnly, assessmentOnly)).status, "succeeded");
  assert.equal((await (await request(`${collection}/${conformityQuestion.id}`)).json()).answer.status, "insufficient_sources");
  assert.equal((await request(collection, { body: { scope: "library", question: "How is FM controlled?" }, key: randomUUID() })).status, 429);
});

test("unusable question answer text fails securely and settles the received usage once", async () => {
  const owner = await provisionPrivateProject();
  const origin = "https://cliath.example";
  const collection = `${origin}/api/projects/${owner.project.id}/questions`;
  const route = createApiRouter({ database, applicationOrigin: origin, verifyIdentity: async () => owner.identity,
    questionReservation: { tokens: "500", costGbp: "0.10" } });
  const headers = { Authorization: "Bearer consultant", Origin: origin, "Content-Type": "application/json" };
  const noAssessment = async () => assert.fail("A project question must use the question adapter");

  // Exercise the same worker path as valid provider replies using only fictional input.
  for (const invalidCharacter of [String.fromCharCode(0), String.fromCharCode(0xd800)]) {
    const queued = await route(new Request(collection, { method: "POST",
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ scope: "library", question: "What is Cliath Guide?" }) }));
    assert.equal(queued.status, 202);
    const { id } = await queued.json();
    const { status } = await runProjectAgentTask(database, id, noAssessment, async (packet) => {
      assert.ok(packet.sources[0]);
      return { answer: { status: "answered", sections: [{ text: `Fictional answer ${invalidCharacter}`, sourceIds: ["S1"] }] },
        usage: { tokens: "120", costGbp: "0.01" } };
    });
    assert.equal(status, "failed");
    assert.equal((await runProjectAgentTask(database, id, noAssessment, async () =>
      assert.fail("A terminal task must not call the adapter again"))).status, "failed");
    const saved = await (await route(new Request(`${collection}/${id}`, { headers }))).json();
    assert.equal(saved.answer, null);
    const ledger = await database.query(`SELECT kind, tokens::text FROM usage_events WHERE task_id = $1 ORDER BY kind::text`, [id]);
    assert.deepEqual(ledger.rows, [
      { kind: "consumed", tokens: "120" }, { kind: "released", tokens: "500" }, { kind: "reserved", tokens: "500" },
    ]);
  }
});

test("blocked assessment and question packets release their reservations before any network call", async () => {
  const owner = await provisionPrivateProject();
  const evidence = await storeSyntheticEvidence(owner, owner.project, "Fictional work order labelled ISO 41001.");
  const reservation = { tokens: "15000", costGbp: "0.20" };
  const assessment = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "evidence_review",
    assessment: {
      mode: "baseline", title: "Fictional work order assessment", scope: "Maintenance",
      audience: "internal", standards: ["Cliath Guide"],
    },
    evidenceVersionIds: [evidence.evidenceId],
  }, reservation);
  const question = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(), {
    taskType: "project_question",
    questionScope: "library",
    question: "How does the Cliath Guide relate to BS 8536?",
  }, reservation);

  const origin = "https://cliath-agent-a1.europe-west2.run.app";
  let networkCalls = 0;
  const recordNetworkCall = async () => {
    networkCalls += 1;
    throw new Error("Blocked packets must never make a network request.");
  };
  const assessmentAgent = cloudAssessmentAgent(origin, recordNetworkCall);
  const questionAgent = cloudQuestionAgent(origin, recordNetworkCall);

  for (const task of [assessment, question]) {
    const execute = () => runProjectAgentTask(database, task.id, assessmentAgent, questionAgent);
    assert.equal((await execute()).status, "failed");
    assert.equal((await execute()).status, "failed");

    const saved = await database.query("SELECT checkpoint ->> 'reason' AS reason FROM agent_tasks WHERE id = $1", [task.id]);
    assert.equal(saved.rows[0].reason, "agent_content_blocked");
    const ledger = await database.query(
      "SELECT kind, tokens::text FROM usage_events WHERE task_id = $1 ORDER BY kind::text", [task.id],
    );
    assert.deepEqual(ledger.rows, [
      { kind: "released", tokens: reservation.tokens },
      { kind: "reserved", tokens: reservation.tokens },
    ]);
  }
  assert.equal(networkCalls, 0);
});

test("assessment service and web intake require separate, explicit configurations", () => {
  const environment = {
    DATABASE_URL: "postgresql://cliath-dev-worker%40conductor-482512.iam@127.0.0.1:5432/cliath",
    CLIATH_ASSESSMENT_SERVICE_ORIGIN: "https://cliath-worker-a1.europe-west2.run.app",
    CLIATH_ASSESSMENT_CALLER_SUBJECT: "107911239267596881103",
    CLIATH_ASSESSMENT_SERVICE_MODE: "worker",
    CLIATH_ASSESSMENT_AGENT_ORIGIN: "https://cliath-agent-a1.europe-west2.run.app",
  };
  assert.equal(assessmentServiceConfiguration(environment).mode, "worker");
  assert.equal(assessmentServiceConfiguration({}), null);
  assert.equal(assessmentServiceConfiguration({ ...environment, CLIATH_ASSESSMENT_AGENT_ORIGIN: "https://arbitrary.example.com" }), null);
  assert.equal(assessmentServiceConfiguration({ ...environment, DATABASE_URL: "postgresql://worker@public.example:5432/cliath" }), null);
  assert.equal(assessmentServiceConfiguration({ ...environment, CLIATH_ASSESSMENT_SERVICE_MODE: "dispatch" }), null);
  assert.equal(configuredAssessmentReservation(environment), undefined);
  const budget = { CLIATH_ASSESSMENTS_ENABLED: "true", CLIATH_ASSESSMENT_TOKENS: "10000", CLIATH_ASSESSMENT_COST_GBP: "0.10" };
  assert.deepEqual(configuredAssessmentReservation(budget), { tokens: "10000", costGbp: "0.10" });
  assert.equal(configuredAssessmentReservation({ ...budget, CLIATH_ASSESSMENT_TOKENS: "0" }), undefined);
});

test("all three project assessment modes preserve scope and publish one reviewed draft each", async () => {
  const owner = await provisionPrivateProject();
  const otherProject = await createProject(database, owner.identity, owner.workspace.id, { name: "Other assessment project" });
  const oppositeOwner = await provisionPrivateProject();
  const selected = await storeSyntheticEvidence(owner, owner.project, "fictional maintenance activity");
  const privateToOther = await storeSyntheticEvidence(owner, otherProject, "inaccessible other project activity");
  await storeSyntheticEvidence(owner, owner.project, "unselected activity from the same project");
  const projectId = owner.project.id;
  const path = `/api/projects/${projectId}/assessments`;
  const origin = "https://cliath.example";
  const auth = { owner: owner.identity, other: oppositeOwner.identity, admin: administratorIdentity };
  const dependencies = { database, applicationOrigin: origin, verifyIdentity: async (token) => auth[token] ?? null };
  const router = createApiRouter({ ...dependencies, assessmentReservation: { tokens: "15000", costGbp: "0.20" } });
  function send(target, method = "GET", body, key, actor = "owner", handler = router) {
    return handler(new Request(`${origin}${target}`, { method, body: body && JSON.stringify(body), headers: {
      Origin: origin, Authorization: `Bearer ${actor}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}),
    } }));
  }
  const base = { title: "Fictional maintenance assessment", scope: "Plant maintenance at the north building", audience: "internal" };
  const reviews = [
    { mode: "baseline", standards: ["Cliath Guide"] },
    { mode: "targeted", standards: ["Cliath Guide"], profile: "procedure-plan", purpose: "Verify the record control." },
    { mode: "discovery", standards: [], profile: "auto", purpose: "Find potential uses for the record." },
  ];
  const baseRequest = { assessment: { ...base, ...reviews[0] }, evidenceVersionIds: [selected.evidenceId] };
  assert.equal((await send(path, "POST", baseRequest, randomUUID(), "owner", createApiRouter(dependencies))).status, 503);
  assert.equal((await send(path, "POST", baseRequest, randomUUID(), "other")).status, 404);
  assert.equal((await send(path, "POST", baseRequest, randomUUID(), "admin")).status, 403);
  assert.equal((await send(path, "POST", { ...baseRequest, evidenceVersionIds: [privateToOther.evidenceId] }, randomUUID())).status, 409);
  assert.equal((await send(path, "POST", { ...baseRequest, assessment: { ...base, ...reviews[2],
    standards: ["Cliath Guide"] } }, randomUUID())).status, 400);
  assert.equal((await send(path, "POST", { ...baseRequest, assessment: { ...baseRequest.assessment,
    standards: ["Unsupported guide"] } }, randomUUID())).status, 400);

  let runs = 0;
  for (const mode of reviews) {
    const key = randomUUID();
    const request = { assessment: { ...base, ...mode }, evidenceVersionIds: [selected.evidenceId] };
    const queued = await send(path, "POST", request, key);
    assert.equal(queued.status, 202, await queued.clone().text());
    const task = await queued.json();
    const list = await (await send(path)).json();
    assert.equal(list.requests.find((item) => item.id === task.id).mode, mode.mode);
    const replay = await send(path, "POST", request, key);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).id, task.id);

    const completed = await runProjectAssessment(database, task.id, async (packet, signal) => {
      runs += 1;
      assert.equal(packet.assessment.mode, mode.mode);
      assert.equal(packet.template.projectAgentId, (await getProject(database, owner.identity, projectId)).agent.id);
      assert.deepEqual(packet.sources.map((source) => source.evidenceVersionId), [selected.evidenceId]);
      assert.ok(packet.template.templateReleaseId && !signal.aborted);
      const draft = assessmentDraft(packet);
      if (mode.mode === "baseline") draft.findings[0].suggestedPriority = "high";
      return { draft, usage: { tokens: "120", costGbp: "0.001" } };
    });
    assert.equal(completed.status, "succeeded");
    assert.deepEqual(await runProjectAssessment(database, task.id, () => { throw new Error("A replay must not invoke the agent."); }),
      { status: "succeeded" });
    const completedList = await (await send(path)).json();
    assert.equal(completedList.requests.some((item) => item.id === task.id), false);
    assert.equal(completedList.assessments.find((item) => item.taskId === task.id).id, completed.assessmentId);
    assert.equal((await send(path, "GET", undefined, undefined, "other")).status, 404);
    const savedPath = `${path}/${completed.assessmentId}`;
    const saved = await (await send(savedPath)).json();
    assert.equal(saved.mode, mode.mode);
    assert.equal(saved.brief.scope, base.scope);
    assert.equal(saved.documents[0].evidenceVersionId, selected.evidenceId);
    assert.equal(saved.findings[0].outcome, mode.mode === "baseline" ? "not demonstrated" : "unknown");
    assert.deepEqual(saved.findings[0].reviewDetails.frameworkResult, mode.mode === "baseline" ? {
      applicability: "applicable", localOutcome: "demonstrated", integratedOutcome: "not demonstrated",
    } : undefined);
    assert.equal(saved.findings[0].reviewDetails.standard, "Cliath Guide");
    assert.equal(saved.findings[0].reviewDetails.candidate, mode.mode === "discovery");
    assert.equal(saved.findings[0].citations[0].excerpt, "fictional maintenance activity");
    assert.equal(saved.officialUseEligible, false);
    assert.equal((await send(savedPath, "GET", undefined, undefined, "admin")).status, 403);
    const reviewPath = `${savedPath}/findings/${saved.findings[0].id}/review`;
    const decision = { decision: "accepted", reviewDate: "2026-12-08", previousRevision: 0 };
    if (mode.mode === "baseline") {
      assert.equal(saved.findings[0].reviewDetails.suggestedPriority, "high");
      assert.equal((await (await send(reviewPath, "POST", decision)).json()).error, "review_priority_required");
      assert.equal((await (await send(reviewPath, "POST", { ...decision, priority: "urgent" })).json()).error, "invalid_review_priority");
    }
    const reviewResponse = await send(reviewPath, "POST", { ...decision, priority: mode.mode === "baseline" ? "medium" : null });
    assert.equal(reviewResponse.status, 201);
    assert.equal((await reviewResponse.json()).priority, mode.mode === "baseline" ? "medium" : null);
    const reportResponse = await send(`${savedPath}/report`, "POST", { previousVersion: 0 });
    assert.equal(reportResponse.status, 201);
    const report = await reportResponse.json();
    assert.equal(report.documentControl.scope, base.scope);
    assert.equal(report.sections.flatMap((section) => section.findings)[0].priority, mode.mode === "baseline" ? "medium" : undefined);
    const reportView = await (await send(`${savedPath}/report`)).json();
    if (mode.mode === "baseline") {
      const markdown = await send(`${savedPath}/report/versions/${report.id}/file/md`);
      assert.equal(markdown.status, 200);
      const content = await markdown.text();
      assert.match(content, /Confirmed priority: Medium/u);
      assert.doesNotMatch(content, /Confirmed priority: High/u);
    }
    if (mode.mode === "discovery") {
      assert.ok(reportView.issueBlockers.some((blocker) => blocker.includes("discovery candidates")));
      assert.match(JSON.stringify(report.sections), /Candidate for review/u);
    }
    const usage = await database.query("SELECT kind FROM usage_events WHERE task_id = $1 ORDER BY kind::text", [task.id]);
    assert.deepEqual(usage.rows.map((event) => event.kind), ["consumed", "released", "reserved"]);
    if (mode.mode === "baseline") {
      const revision = await send(reviewPath, "POST", { ...decision, previousRevision: 1, decision: "rejected", note: "Incorrect scope." });
      assert.equal(revision.status, 201);
      assert.equal((await revision.json()).priority, null);
      const outdatedReport = await (await send(`${savedPath}/report`)).json();
      assert.equal(outdatedReport.stale, true);
      assert.equal(outdatedReport.report.sections.flatMap((section) => section.findings)[0].priority, "medium");
    }
  }
  assert.equal(runs, 3);
});

test("assessment leases reject invented citations and retire stale provider responses", async () => {
  const owner = await provisionPrivateProject();
  const projectId = owner.project.id;
  const selected = await storeSyntheticEvidence(owner, owner.project, "selected original material");
  const unselected = await storeSyntheticEvidence(owner, owner.project, "unselected private material");
  const assessment = { mode: "targeted", title: "Fictional source check", scope: "One selected building",
    audience: "internal", standards: ["Cliath Guide"], purpose: "Check this record.", profile: "auto" };
  async function request() {
    return createAgentTask(database, owner.identity, projectId, randomUUID(), {
      taskType: "evidence_review", assessment, evidenceVersionIds: [selected.evidenceId],
    }, { tokens: "15000", costGbp: "0.20" });
  }

  const forged = await request();
  const rejected = await runProjectAssessment(database, forged.id, async (packet) => {
    assert.equal((await runProjectAssessment(database, forged.id, () => { throw new Error("The lease is busy."); })).status, "busy");
    const draft = assessmentDraft(packet);
    draft.findings[0].citations[0].evidenceVersionId = unselected.evidenceId;
    return { draft };
  });
  assert.equal(rejected.status, "failed");

  const outOfScope = await request();
  const wrongStandard = await runProjectAssessment(database, outOfScope.id, async (packet) => {
    const draft = assessmentDraft(packet);
    draft.findings[0].standard = "ISO 55001";
    return { draft };
  });
  assert.equal(wrongStandard.status, "failed");

  const beyondBudget = await request();
  const overrun = await runProjectAssessment(database, beyondBudget.id, async (packet) => ({ draft: assessmentDraft(packet),
    usage: { tokens: "15001", costGbp: "0.20" } }));
  assert.equal(overrun.status, "failed");
  const overrunUsage = await database.query("SELECT tokens::text AS tokens FROM usage_events WHERE task_id = $1 AND kind = 'consumed'", [beyondBudget.id]);
  assert.deepEqual(overrunUsage.rows, [{ tokens: "15001" }]);

  const retry = await request();
  await assert.rejects(runProjectAssessment(database, retry.id, async () => { throw new Error("Fictional provider outage"); }),
    /Fictional provider outage/);
  await database.query("UPDATE assessment_task_runs SET expires_at = clock_timestamp() - interval '1 second' WHERE task_id = $1", [retry.id]);
  const settled = await runProjectAssessment(database, retry.id, async (packet) => ({ draft: assessmentDraft(packet) }));
  assert.equal(settled.status, "succeeded");

  const pending = await request();
  const stale = await runProjectAssessment(database, pending.id, async (packet) => {
    await storeSyntheticEvidence(owner, owner.project, "new version", selected.documentId, 2);
    return { draft: assessmentDraft(packet) };
  });
  assert.equal(stale.status, "cancelled");
  const after = await database.query("SELECT task_id FROM project_assessments WHERE task_id IN ($1, $2, $3, $4, $5)",
    [forged.id, retry.id, pending.id, outOfScope.id, beyondBudget.id]);
  assert.deepEqual(after.rows, [{ task_id: retry.id }]);
});

test("hybrid retrieval and evidence-review tasks reject cross-project evidence", async () => {
  const consultant = await provisionPrivateProject();
  const otherProject = await createProject(database, consultant.identity,
    consultant.workspace.id, { name: "Other retrieval project" });

  const firstEvidence = await storeSyntheticEvidence(consultant, consultant.project,
    "Maintenance evidence PROJECT_A_ONLY");
  const otherEvidence = await storeSyntheticEvidence(consultant, otherProject,
    "Maintenance evidence PROJECT_B_ONLY");

  await withAccountContext(database, administratorIdentity, async (databaseTransaction) => {
    for (const privateTable of ["evidence_versions", "retrieval_chunks", "agent_tasks"]) {
      const hiddenRecords = await databaseTransaction.query(`SELECT * FROM ${privateTable}`);
      assert.equal(hiddenRecords.rows.length, 0, privateTable);
    }
  }, consultant.project.id);

  const search = {
    query: "maintenance",
    embedding: firstEvidence.embedding,
    embeddingModel: "synthetic-model",
    embeddingVersion: "v1",
  };

  const results = await searchProjectEvidence(database, consultant.identity, consultant.project.id, search);
  assert.deepEqual(results.map((result) => result.content), ["Maintenance evidence PROJECT_A_ONLY"]);

  const reservation = { tokens: "1000", costGbp: "0.250000" };
  await assert.rejects(createAgentTask(database, consultant.identity, consultant.project.id,
    randomUUID(), { taskType: "evidence_review", evidenceVersionIds: [otherEvidence.evidenceId] },
    reservation), /Selected evidence is unavailable/);

  const task = await createAgentTask(database, consultant.identity, consultant.project.id,
    randomUUID(), { taskType: "evidence_review", evidenceVersionIds: [firstEvidence.evidenceId] },
    reservation);
  assert.equal(task.state, "pending_dispatch");

  await database.query("UPDATE evidence_versions SET state = 'withdrawn' WHERE id = $1", [firstEvidence.evidenceId]);
  assert.equal((await searchProjectEvidence(database, consultant.identity, consultant.project.id, search)).length, 0);
});

test("the fixed worker cites only its assigned synthetic version and is idempotent", async () => {
  const consultant = await provisionPrivateProject();
  const otherProject = await createProject(database, consultant.identity,
    consultant.workspace.id, { name: "Other work-order project" });
  const selected = await storeSyntheticEvidence(consultant, consultant.project, "Selected work order");
  await storeSyntheticEvidence(consultant, consultant.project, "Unselected work order");
  const unrelated = await storeSyntheticEvidence(consultant, otherProject, "Other project evidence");
  const task = await createAgentTask(database, consultant.identity, consultant.project.id, randomUUID(),
    { taskType: "evidence_review", evidenceVersionIds: [selected.evidenceId] },
    { tokens: "100", costGbp: "0.010000" });
  const binding = { consultantId: consultant.accountId, projectId: consultant.project.id, taskId: task.id };

  await assert.rejects(runSyntheticReview(database, { ...binding, projectId: otherProject.id }), /unavailable/);
  const draft = await runSyntheticReview(database, binding);
  assert.deepEqual(draft.citations, [{ evidenceVersionId: selected.evidenceId, sourceAnchor: "page:1" }]);
  assert.deepEqual(await runSyntheticReview(database, binding), draft);

  const memory = await readProjectMemory(database, consultant.identity, consultant.project.id);
  assert.equal(memory.length, 1);
  assert.equal(memory[0].kind, "agent_message");
  assert.ok(memory[0].content.includes(selected.evidenceId));
  assert.ok(!memory[0].content.includes(unrelated.evidenceId));
  assert.deepEqual(await readProjectMemory(database, consultant.identity, otherProject.id), []);
  assert.equal((await listAgentTasks(database, consultant.identity, consultant.project.id))[0].state, "succeeded");
});

test("private evidence reservations survive a failed storage response and retire replaced evidence", async () => {
  const owner = await provisionPrivateProject();
  const other = await provisionPrivateProject();
  const sameOwnerOtherProject = await createProject(database, owner.identity, owner.workspace.id, { name: "Other file project" });
  const objects = new Map();
  let reads = 0;
  let interrupted = false;
  const evidenceStorage = {
    bucket: "cliath-test-private-evidence",
    async create(object, bytes) {
      const prior = objects.get(object);
      if (prior) return { byteSize: prior.bytes.length, generation: prior.generation, reused: true };
      const generation = String(objects.size + 1);
      objects.set(object, { bytes: Buffer.from(bytes), generation });
      if (!interrupted) {
        interrupted = true;
        throw new Error("Synthetic connection dropped after cloud write");
      }
      return { byteSize: bytes.length, generation, reused: false };
    },
    async read(object, generation, byteLimit) {
      reads += 1;
      const original = objects.get(object);
      assert.equal(original.generation, generation);
      assert.ok(original.bytes.length <= byteLimit);
      return original.bytes;
    },
  };
  const identities = { owner: owner.identity, other: other.identity, admin: administratorIdentity };
  const origin = "https://cliath.example";
  const dependencies = { database, applicationOrigin: origin, verifyIdentity: async (token) => identities[token] ?? null };
  const route = createApiRouter({ ...dependencies, evidenceStorage });
  const uploadPath = `/api/projects/${owner.project.id}/evidence`;
  function upload(filename, bytes, uploadId, replacement, actor = "owner", handler = route) {
    const headers = {
      Authorization: `Bearer ${actor}`, Origin: origin, "Content-Type": "application/octet-stream",
      "X-Cliath-File-Name": encodeURIComponent(filename), "Idempotency-Key": uploadId,
    };
    if (replacement) headers["X-Cliath-Replaces"] = replacement;
    return handler(new Request(`${origin}${uploadPath}`, { method: "POST", body: bytes, headers }));
  }
  function send(path, actor = "owner", method = "GET", body = {}, requestOrigin = origin) {
    const headers = { Authorization: `Bearer ${actor}`, Origin: requestOrigin, "Content-Type": "application/json" };
    return route(new Request(`${origin}${path}`, { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined }));
  }
  const input = "First line\nPlant maintenance record, rev 1.\n";
  const key = randomUUID();
  assert.equal((await upload("original.txt", input, key, null, "other")).status, 404);
  assert.equal((await upload("original.txt", input, key, null, "admin")).status, 403);
  const disabled = await upload("original.txt", input, key, null, "owner", createApiRouter(dependencies));
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).error, "evidence_storage_not_configured");
  assert.equal((await upload("two/folders.txt", input, randomUUID())).status, 400);
  assert.equal((await upload("large.txt", Buffer.alloc(maximumTextEvidenceBytes + 1, 0x41), randomUUID())).status, 413);
  assert.equal((await upload("bad.pdf", "not PDF data", randomUUID())).status, 422);
  assert.equal(objects.size, 0);

  const interruptedUpload = await upload("original.txt", input, key);
  assert.equal(interruptedUpload.status, 503);
  assert.equal(objects.size, 1);
  assert.deepEqual((await (await send(uploadPath)).json()).files, []);
  const recovered = await upload("original.txt", input, key);
  assert.equal(recovered.status, 200);
  const original = await recovered.json();
  assert.equal(original.state, "ready");
  assert.equal(original.version, 1);
  assert.equal(original.latest, true);
  assert.equal(reads, 1);
  assert.equal((await (await upload("original.txt", input, key)).json()).id, original.id);
  assert.equal(reads, 1);
  assert.equal((await upload("original.txt", "a different file", key)).status, 409);
  assert.equal(objects.size, 1);
  assert.equal((await send(`${uploadPath}/${original.id}/file`, "other")).status, 404);
  assert.equal((await send(`${uploadPath}/${original.id}/file`, "admin")).status, 403);
  assert.equal((await send(`/api/projects/${sameOwnerOtherProject.id}/evidence/${original.id}/file`)).status, 404);
  assert.equal(reads, 1);
  const originalDownload = await send(`${uploadPath}/${original.id}/file`);
  assert.equal(originalDownload.status, 200);
  assert.match(originalDownload.headers.get("content-disposition"), /attachment.*original\.txt/);
  assert.equal(await originalDownload.text(), input);
  const extract = await (await send(`${uploadPath}/${original.id}/extracts`)).json();
  assert.deepEqual(extract.extracts.map(({ anchor, content }) => ({ anchor, content })), [
    { anchor: "line:1", content: "First line" }, { anchor: "line:2", content: "Plant maintenance record, rev 1." },
  ]);
  const searchPath = `${uploadPath}/search`;
  const searchBody = { query: "maintenance" };
  const searchResponse = await send(searchPath, "owner", "POST", searchBody);
  assert.equal(searchResponse.status, 200);
  assert.equal(searchResponse.headers.get("cache-control"), "no-store");
  const search = await searchResponse.json();
  assert.deepEqual(search.matches, await searchProjectEvidence(database, owner.identity, owner.project.id, searchBody));
  assert.deepEqual(search.matches.map(({ id, evidenceVersionId, sourceAnchor }) => ({ id, evidenceVersionId, sourceAnchor })), [
    { id: extract.extracts[1].id, evidenceVersionId: original.id, sourceAnchor: "line:2" },
  ]);
  assert.equal((await send(searchPath, "owner", "POST", searchBody, "https://unrelated.example")).status, 403);
  assert.equal((await send(searchPath, "other", "POST", searchBody)).status, 404);
  assert.equal((await send(searchPath, "admin", "POST", searchBody)).status, 403);
  const siblingSearchPath = `/api/projects/${sameOwnerOtherProject.id}/evidence/search`;
  const siblingSearch = await send(siblingSearchPath, "owner", "POST", searchBody);
  assert.equal(siblingSearch.status, 200);
  assert.deepEqual(await siblingSearch.json(), { matches: [] });
  for (const query of ["", " ", "a".repeat(2001)]) {
    assert.equal((await send(searchPath, "owner", "POST", { query })).status, 400);
  }
  assert.equal((await send(searchPath, "owner", "POST", { query: "a".repeat(65536) })).status, 413);
  const retiredRoute = await send(`${searchPath}?q=maintenance`);
  assert.equal(retiredRoute.status, 405);
  assert.equal(retiredRoute.headers.get("allow"), "POST");

  // Stand in for assessment interpretation while exercising task selection,
  // citation writes, consultant review and report export with real uploaded bytes.
  const task = await createAgentTask(database, owner.identity, owner.project.id, randomUUID(),
    { taskType: "evidence_review", evidenceVersionIds: [original.id] }, { tokens: "100", costGbp: "0.01" });
  const assessmentId = randomUUID();
  const findingId = randomUUID();
  await database.transaction(async (transaction) => {
    await transaction.query("SET LOCAL ROLE cliath_worker");
    await transaction.query("SELECT set_config('cliath.actor_id', $1, true), set_config('cliath.project_id', $2, true)",
      [owner.accountId, owner.project.id]);
    await transaction.query("UPDATE agent_tasks SET state = 'running' WHERE id = $1", [task.id]);
    await transaction.query(
      `INSERT INTO project_assessments (id, consultant_id, client_workspace_id, project_id, task_id, title)
       VALUES ($1, $2, $3, $4, $5, 'Assessment of uploaded evidence')`,
      [assessmentId, owner.accountId, owner.workspace.id, owner.project.id, task.id],
    );
    await transaction.query(
      `INSERT INTO assessment_findings (id, consultant_id, project_id, assessment_id, position,
         criterion_reference, title, outcome, interpretation, action)
       VALUES ($1, $2, $3, $4, 1, 'O03', 'Maintenance record', 'unknown',
         'The test file records maintenance activity.', 'Confirm what work the entry covers.')`,
      [findingId, owner.accountId, owner.project.id, assessmentId],
    );
    await transaction.query(
      `INSERT INTO assessment_citations (finding_id, chunk_id, consultant_id, project_id)
       SELECT $1, id, consultant_id, project_id FROM retrieval_chunks
       WHERE evidence_version_id = $2 AND source_anchor = 'line:2'`,
      [findingId, original.id],
    );
    await transaction.query("UPDATE agent_tasks SET state = 'succeeded' WHERE id = $1", [task.id]);
  });

  const assessmentPath = `/api/projects/${owner.project.id}/assessments/${assessmentId}`;
  const assessmentResponse = await send(assessmentPath);
  assert.equal(assessmentResponse.status, 200);
  const { findings } = await assessmentResponse.json();
  assert.equal(findings[0].citations[0].excerpt, "Plant maintenance record, rev 1.");
  const review = await send(`${assessmentPath}/findings/${findingId}/review`, "owner", "POST",
    { decision: "accepted", previousRevision: 0, reviewDate: "2026-12-08" });
  assert.equal(review.status, 201);
  const draftResponse = await send(`${assessmentPath}/report`, "owner", "POST", { previousVersion: 0 });
  assert.equal(draftResponse.status, 201);
  const draft = await draftResponse.json();
  const reportFile = await send(`${assessmentPath}/report/versions/${draft.id}/file/md`);
  assert.equal(reportFile.status, 200);
  assert.match(await reportFile.text(), /original\\\.txt · line:2/);

  const storedObject = [...objects.values()][0];
  const originalBytes = storedObject.bytes;
  storedObject.bytes = Buffer.alloc(originalBytes.length, 0x41);
  assert.equal((await send(`${uploadPath}/${original.id}/file`)).status, 409);
  storedObject.bytes = originalBytes;

  const updated = await upload("revised.md", "New record: inspection completed.", randomUUID(), original.id);
  assert.equal(updated.status, 201);
  const newVersion = await updated.json();
  assert.equal(newVersion.documentId, original.documentId);
  assert.equal(newVersion.version, 2);
  assert.equal((await send(`${uploadPath}/${original.id}/file`)).status, 404);
  assert.equal((await send(`${uploadPath}/${original.id}/extracts`)).status, 404);
  assert.deepEqual((await (await send(searchPath, "owner", "POST", searchBody)).json()).matches, []);
  const supersededAssessment = await (await send(assessmentPath)).json();
  assert.equal(supersededAssessment.findings[0].citations[0].excerpt, null);
  assert.equal((await upload("late.txt", "Already superseded", randomUUID(), original.id)).status, 409);
  await assert.rejects(
    createAgentTask(database, owner.identity, owner.project.id, randomUUID(),
      { taskType: "evidence_review", evidenceVersionIds: [original.id] }, { tokens: "100", costGbp: "0.01" }),
    /Selected evidence is unavailable/,
  );
  assert.equal((await send(`${uploadPath}/${newVersion.id}/withdraw`, "owner", "POST")).status, 200);
  assert.equal((await send(`${uploadPath}/${newVersion.id}/file`)).status, 404);
  assert.equal((await send(`${uploadPath}/${original.id}/file`)).status, 404);
  const staged = await (await upload("staged.pdf", "%PDF-1.7\n% staged fixture", randomUUID())).json();
  assert.equal(staged.state, "unscanned");
  assert.equal((await send(`${uploadPath}/${staged.id}/file`)).status, 404);
  assert.equal((await send(`${uploadPath}/${staged.id}/withdraw`, "owner", "POST")).status, 200);
});

test("only the document processor can publish a clean, current version from a private lease", async () => {
  const owner = await provisionPrivateProject();
  const secondProject = await createProject(database, owner.identity, owner.workspace.id, { name: "Second processing project" });
  const objects = new Map();
  const fetched = [];
  const storage = {
    bucket: "cliath-processor-test-bucket",
    async create(object, bytes) {
      const stored = { bytes: Buffer.from(bytes), generation: String(1000 + objects.size) };
      objects.set(object, stored);
      return { generation: stored.generation, byteSize: stored.bytes.length, reused: false };
    },
    async read(object, generation, byteLimit) {
      fetched.push(object);
      const stored = objects.get(object);
      assert.equal(stored.generation, generation);
      assert.equal(stored.bytes.length, byteLimit);
      return stored.bytes;
    },
  };
  const origin = "https://cliath.example";
  const api = createApiRouter({ database, applicationOrigin: origin, evidenceStorage: storage,
    verifyIdentity: async (token) => token === "owner" ? owner.identity : token === "admin" ? administratorIdentity : null });
  const mainPath = `/api/projects/${owner.project.id}/evidence`;
  const otherPath = `/api/projects/${secondProject.id}/evidence`;
  const pdfMediaType = "application/pdf";

  async function upload(path, filename, content, replaces) {
    const headers = { Authorization: "Bearer owner", Origin: origin, "Content-Type": "application/octet-stream",
      "X-Cliath-File-Name": filename, "Idempotency-Key": randomUUID() };
    if (replaces) headers["X-Cliath-Replaces"] = replaces;
    const response = await api(new Request(`${origin}${path}`, { method: "POST", headers, body: `%PDF-1.7\n${content}` }));
    assert.equal(response.status, 201);
    return response.json();
  }

  function get(path, actor = "owner") {
    return api(new Request(`${origin}${path}`, { headers: { Authorization: `Bearer ${actor}`, Origin: origin } }));
  }

  function cleanResult(source, mediaType) {
    return { status: "ready", document: {
      scanPolicy: "cliath-clamav-v1", sourceSha256: evidenceHash(source), byteSize: source.length, mediaType,
      extractionVersion: "cliath-evidence-extractor/1", pdfPagesWithoutText: [],
      extracts: [{ anchor: "page:3", content: "Fictional plant inspection record" }],
    } };
  }

  function restrictedQuery(role, statement, parameters) {
    return database.transaction(async (transaction) => {
      await transaction.query(`SET LOCAL ROLE ${role}`);
      return transaction.query(statement, parameters);
    });
  }

  const original = await upload(mainPath, "inspection.pdf", "fictional file");
  const separate = await upload(otherPath, "separate.pdf", "different project source");
  assert.equal(original.state, "unscanned");
  assert.equal((await get(`${mainPath}/${original.id}/file`)).status, 404);
  for (const role of ["cliath_application", "cliath_worker"]) {
    await assert.rejects(restrictedQuery(role, "SELECT * FROM cliath_claim_evidence_processing()"), /permission denied/);
  }
  await assert.rejects(restrictedQuery("cliath_evidence_processor", "SELECT * FROM evidence_versions"), /permission denied/);
  await assert.rejects(restrictedQuery("cliath_evidence_processor", "SELECT * FROM evidence_processing_jobs"), /permission denied/);

  const firstResult = await processNextEvidence(database, storage, async (source, mediaType) => {
    assert.equal(source.toString(), "%PDF-1.7\nfictional file");
    assert.equal(mediaType, pdfMediaType);
    return cleanResult(source, mediaType);
  });
  assert.equal(firstResult, "ready");
  assert.deepEqual(fetched, [`projects/${owner.project.id}/evidence/${original.id}`]);
  const search = await (await api(new Request(`${origin}${mainPath}/search`, { method: "POST",
    headers: { Authorization: "Bearer owner", Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ query: "inspection" }),
  }))).json();
  assert.deepEqual(search.matches.map((match) => match.sourceAnchor), ["page:3"]);
  assert.equal((await get(`${mainPath}/${original.id}/file`, "admin")).status, 403);
  assert.equal((await get(`${otherPath}/${original.id}/extracts`)).status, 404);
  assert.equal((await get(`${otherPath}/${separate.id}/extracts`)).status, 404);

  const separateResult = await processNextEvidence(database, storage, async () => ({ status: "quarantined" }));
  assert.equal(separateResult, "quarantined");
  const separateFiles = await (await get(otherPath)).json();
  assert.equal(separateFiles.files[0].state, "quarantined");
  assert.equal(separateFiles.files[0].processingOutcome, "quarantined");
  assert.equal((await get(`${otherPath}/${separate.id}/file`)).status, 404);

  const pending = await upload(mainPath, "pending.pdf", "the original to replace");
  let replacement;
  const stale = await processNextEvidence(database, storage, async (source, mediaType) => {
    replacement = await upload(mainPath, "replacement.pdf", "the current source", pending.id);
    return cleanResult(source, mediaType);
  });
  assert.equal(stale, "discarded");
  assert.equal((await get(`${mainPath}/${pending.id}/extracts`)).status, 404);
  const requiresOcr = await processNextEvidence(database, storage, async () => ({ status: "needs_ocr" }));
  assert.equal(requiresOcr, "needs_ocr");
  const files = await (await get(mainPath)).json();
  assert.equal(files.files.find((file) => file.id === replacement.id).processingOutcome, "needs_ocr");
  assert.equal((await get(`${mainPath}/${replacement.id}/file`)).status, 404);

  const soonWithdrawn = await upload(mainPath, "withdrawn.pdf", "a file withdrawn during processing");
  const withdrawnResult = await processNextEvidence(database, storage, async (source, mediaType) => {
    const withdrawal = await api(new Request(`${origin}${mainPath}/${soonWithdrawn.id}/withdraw`, {
      method: "POST", body: "{}", headers: { Authorization: "Bearer owner", Origin: origin, "Content-Type": "application/json" },
    }));
    assert.equal(withdrawal.status, 200);
    return cleanResult(source, mediaType);
  });
  assert.equal(withdrawnResult, "discarded");
  assert.equal((await get(`${mainPath}/${soonWithdrawn.id}/file`)).status, 404);

  const corrupted = await upload(mainPath, "corrupted.pdf", "the original differs from storage");
  objects.get(`projects/${owner.project.id}/evidence/${corrupted.id}`).bytes[0] = 0;
  let passedToParser = false;
  const corruptResult = await processNextEvidence(database, storage, async () => {
    passedToParser = true;
    return { status: "unreadable" };
  });
  assert.equal(corruptResult, "integrity_mismatch");
  assert.equal(passedToParser, false);

  const waiting = await upload(mainPath, "paused.pdf", "wait for the correct project revision");
  const { rows: [abandoned] } = await restrictedQuery("cliath_evidence_processor", "SELECT * FROM cliath_claim_evidence_processing()");
  assert.ok(abandoned.leaseToken);
  await database.query("UPDATE evidence_processing_jobs SET available_at = clock_timestamp() - interval '1 second' WHERE evidence_version_id = $1", [waiting.id]);
  const { rows: [expired] } = await restrictedQuery("cliath_evidence_processor",
    "SELECT cliath_finish_evidence_processing($1, 'quarantined', NULL) AS outcome", [abandoned.leaseToken]);
  assert.equal(expired.outcome, "ignored");
  const deferred = await processNextEvidence(database, storage, async (source, mediaType) => {
    const closed = await changeProjectState(database, owner.identity, owner.project.id, "closed", 1);
    await changeProjectState(database, owner.identity, owner.project.id, "open", closed.recordVersion);
    return cleanResult(source, mediaType);
  });
  assert.equal(deferred, "deferred");
  assert.equal((await get(`${mainPath}/${waiting.id}/extracts`)).status, 404);

  await database.query("UPDATE evidence_processing_jobs SET available_at = clock_timestamp() - interval '1 second' WHERE evidence_version_id = $1", [waiting.id]);
  const invalidReply = await processNextEvidence(database, storage, async (source, mediaType) => {
    const reply = cleanResult(source, mediaType);
    reply.document.extracts[0].anchor = "line:1";
    return reply;
  });
  assert.equal(invalidReply, "retry");
  assert.equal((await get(`${mainPath}/${waiting.id}/extracts`)).status, 404);
  await database.query("UPDATE evidence_processing_jobs SET available_at = clock_timestamp() - interval '1 second' WHERE evidence_version_id = $1", [waiting.id]);
  assert.equal(await processNextEvidence(database, storage, async () => { throw new Error("synthetic scanner outage"); }), "unavailable");
  assert.equal((await get(`${mainPath}/${waiting.id}/extracts`)).status, 404);
});

test("the document processor sends evidence only to the configured Cloud Run audience", async () => {
  const calls = [];
  const parse = googleDocumentParser("https://cliath-parser.example.run.app", async (address, request) => {
    calls.push({ address, request });
    if (calls.length === 1) return new Response("platform.id.token", { headers: { "Metadata-Flavor": "Google" } });
    return Response.json({ status: "needs_ocr" });
  });
  assert.deepEqual(await parse(Buffer.from("fictional PDF"), "application/pdf"), { status: "needs_ocr" });
  assert.equal(calls[0].address.searchParams.get("audience"), "https://cliath-parser.example.run.app");
  assert.equal(calls[1].address.href, "https://cliath-parser.example.run.app/extract");
  assert.deepEqual(calls[1].request.headers, { Authorization: "Bearer platform.id.token", "Content-Type": "application/pdf" });
  assert.equal(Buffer.from(calls[1].request.body).toString(), "fictional PDF");
  assert.ok(calls.every((call) => call.request.redirect === "error"));
  assert.throws(() => googleDocumentParser("https://cliath-parser.example.run.app/outside"), /origin_invalid/);
});

test("Cloud Storage uses conditional creation and reads the exact stored generation", async () => {
  const bucket = "cliath-test-private-evidence";
  const object = "projects/test/evidence/file";
  const metadata = { bucket, name: object, generation: "935607422106821", size: "3" };
  const calls = [];
  const storage = googleEvidenceStorage(bucket, async () => "synthetic-cloud-token", async (address, options) => {
    calls.push({ address, options });
    if (options.method === "POST") return new Response(null, { status: 412 });
    if (address.searchParams.get("alt") === "media") return new Response("abc");
    return Response.json(metadata);
  });
  const saved = await storage.create(object, Buffer.from("abc"), "text/plain");
  assert.deepEqual(saved, { generation: metadata.generation, byteSize: 3, reused: true });
  assert.equal(calls[0].address.searchParams.get("ifGenerationMatch"), "0");
  assert.equal(calls[0].address.searchParams.get("name"), object);
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer synthetic-cloud-token");
  assert.equal((await storage.read(object, saved.generation, saved.byteSize)).toString(), "abc");
  assert.equal(calls[2].address.searchParams.get("generation"), metadata.generation);
  assert.equal(calls[2].address.searchParams.get("ifGenerationMatch"), metadata.generation);
  assert.ok(calls.every((call) => call.address.hostname === "storage.googleapis.com" && call.options.redirect === "error"));
});

test("a scoped assessment preserves named decisions and invalidates reviews of replaced evidence", async () => {
  const consultant = await provisionPrivateProject();
  const anotherConsultant = await provisionPrivateProject();
  const anotherProject = await createProject(database, consultant.identity, consultant.workspace.id,
    { name: "Unrelated review project" });
  const evidence = await storeSyntheticEvidence(consultant, consultant.project, "Check the work order completion date.");
  const unselected = await storeSyntheticEvidence(consultant, consultant.project, "Unselected sentinel work order.");
  const task = await createAgentTask(database, consultant.identity, consultant.project.id, randomUUID(),
    { taskType: "evidence_review", evidenceVersionIds: [evidence.evidenceId] },
    { tokens: "100", costGbp: "0.010000" });
  const binding = { consultantId: consultant.accountId, projectId: consultant.project.id, taskId: task.id };
  await runSyntheticReview(database, binding);
  await runSyntheticReview(database, binding);

  const identities = {
    owner: consultant.identity,
    other: anotherConsultant.identity,
    admin: administratorIdentity,
  };
  const applicationOrigin = "https://cliath.example";
  const route = createApiRouter({
    database, applicationOrigin,
    verifyIdentity: async (token) => identities[token] ?? null,
  });
  function request(path, body, actor = "owner") {
    return route(new Request(`${applicationOrigin}/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${actor}`, Origin: applicationOrigin, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    }));
  }

  const assessmentList = `projects/${consultant.project.id}/assessments`;
  const result = await request(assessmentList);
  assert.equal(result.status, 200);
  const { assessments } = await result.json();
  assert.equal(assessments.length, 1);
  const assessmentPath = `${assessmentList}/${assessments[0].id}`;
  const { findings: [finding] } = await (await request(assessmentPath)).json();
  assert.equal(finding.criterionReference, "O03");
  assert.equal(finding.evidenceCurrent, true);
  assert.equal(finding.citations[0].excerpt, "Check the work order completion date.");
  assert.equal(finding.citations[0].sourceAnchor, "page:1");
  assert.equal(finding.review, null);
  assert.equal((await request(assessmentPath, undefined, "other")).status, 404);
  assert.equal((await request(assessmentPath, undefined, "admin")).status, 403);
  assert.equal((await request(`projects/${anotherProject.id}/assessments/${assessments[0].id}`)).status, 404);

  const knowledgePath = `projects/${consultant.project.id}/knowledge`;
  const assessmentSearch = { scope: "assessment", assessmentId: assessments[0].id };
  const library = await (await request(knowledgePath, { scope: "library", query: "O03" })).json();
  assert.equal(library.requirements[0].id, "O03");
  assert.ok(library.requirements[0].conditions.length > 0);
  assert.equal(library.standards.length, 0);
  const standard = await (await request(knowledgePath, { scope: "library", query: "Cliath Guide" })).json();
  assert.equal(standard.standards[0].id, "Cliath Guide");
  const guidance = await (await request(knowledgePath, {
    scope: "library", query: "How does the Cliath Guide use linked conditions?",
  })).json();
  assert.equal(guidance.guidance.title, "Connect evidence across controls");
  assert.deepEqual(guidance.standards.map((guide) => guide.id), ["Cliath Guide"]);
  assert.ok(guidance.guidance.sources.some((source) => source.href.endsWith("/framework/Cliath-Evidence-and-Interactions-Guide-v0.2.md")));
  const conformity = await (await request(knowledgePath, {
    scope: "library", query: "Does our building comply with Cliath Guide?",
  })).json();
  assert.equal(conformity.guidance.requiresAssessment, true);
  assert.doesNotMatch(JSON.stringify(conformity), /Check the work order completion date/);
  const unsupported = await (await request(knowledgePath, { scope: "library", query: "How far away is Neptune?" })).json();
  assert.equal(unsupported.guidance, null);
  assert.equal((await request(knowledgePath, assessmentSearch, "other")).status, 404);
  assert.equal((await request(knowledgePath, assessmentSearch, "admin")).status, 403);
  assert.equal((await request(`projects/${anotherProject.id}/knowledge`, assessmentSearch)).status, 404);
  assert.equal((await request(knowledgePath, { scope: "assessment", assessmentId: "invalid" })).status, 400);
  const workOrderResults = await (await request(knowledgePath, { ...assessmentSearch, query: "work order" })).json();
  const currentSource = workOrderResults.matches.find((match) => match.kind === "evidence");
  assert.match(currentSource.href, new RegExp(evidence.evidenceId));
  assert.doesNotMatch(JSON.stringify(workOrderResults), /Unselected sentinel/);
  assert.equal(workOrderResults.guidance.title, "Sample a maintenance control");
  const excerptPath = `projects/${consultant.project.id}/evidence/${evidence.evidenceId}/extracts/${currentSource.id}`;
  assert.equal((await (await request(excerptPath)).json()).excerpt.content, "Check the work order completion date.");
  assert.equal((await request(excerptPath, undefined, "other")).status, 404);
  assert.equal((await request(excerptPath.replace(evidence.evidenceId, unselected.evidenceId))).status, 404);

  const reviewPath = `${assessmentPath}/findings/${finding.id}/review`;
  const decision = { decision: "accepted-with-amendment", note: "Completion records require verification.",
    reviewDate: "2026-12-08", previousRevision: 0 };
  assert.equal((await request(reviewPath, decision, "other")).status, 404);
  assert.equal((await request(reviewPath, decision, "admin")).status, 403);
  assert.equal((await request(reviewPath, { ...decision, reviewerName: "Someone else" })).status, 400);
  assert.equal((await request(reviewPath, { ...decision, reviewDate: "2026-02-30" })).status, 400);
  assert.equal((await request(reviewPath, { ...decision, note: "" })).status, 400);

  const recorded = await request(reviewPath, decision);
  assert.equal(recorded.status, 201);
  assert.deepEqual(await recorded.json(), {
    revision: 1, reviewerName: "Synthetic account", reviewDate: decision.reviewDate,
    decision: decision.decision, note: decision.note, priority: null,
  });
  assert.equal((await request(reviewPath, decision)).status, 409);
  const revised = await request(reviewPath, { ...decision, decision: "rejected",
    note: "The record does not establish closure.", previousRevision: 1 });
  assert.equal(revised.status, 201);
  assert.equal((await revised.json()).revision, 2);

  const history = await database.query(
    "SELECT revision, decision FROM assessment_reviews WHERE finding_id = $1 ORDER BY revision", [finding.id],
  );
  assert.deepEqual(history.rows, [
    { revision: 1, decision: "accepted-with-amendment" }, { revision: 2, decision: "rejected" },
  ]);
  const reportPath = `${assessmentPath}/report`;
  const draftResponse = await request(reportPath, { previousVersion: 0 });
  assert.equal(draftResponse.status, 201);
  const draft = await draftResponse.json();
  assert.equal(draft.sections.length, 32);
  assert.ok(!JSON.stringify(draft).includes("The record does not establish closure."));
  const namedFinding = await (await request(knowledgePath, { ...assessmentSearch, query: "Who reviewed F-1?" })).json();
  assert.equal(namedFinding.matches.length, 1);
  assert.match(namedFinding.matches[0].metadata, /Synthetic account · 2026-12-08 · Rejected/);
  assert.match(namedFinding.matches[0].sources[0].href, new RegExp(`#source-${finding.id}-${currentSource.id}$`));
  const reportResults = await (await request(knowledgePath, { ...assessmentSearch, query: "document control" })).json();
  assert.ok(reportResults.matches.some((match) => match.href.endsWith(`#document-control`)));
  const blocked = await request(`${reportPath}/issue`, { previousVersion: draft.version, confirmIssue: true });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).message, /draft use only/);
  await assert.rejects(database.transaction(async (transaction) => {
    await transaction.exec("SET LOCAL ROLE cliath_worker");
    await transaction.query("SELECT set_config('cliath.actor_id', $1, true), set_config('cliath.project_id', $2, true)",
      [consultant.accountId, consultant.project.id]);
    await transaction.query("SELECT * FROM assessment_reviews");
  }), /permission denied/);

  await changeProjectState(database, consultant.identity, consultant.project.id, "closed", consultant.project.recordVersion);
  assert.equal((await request(reviewPath, { ...decision, previousRevision: 2 })).status, 409);
  const closedProject = await getProject(database, consultant.identity, consultant.project.id);
  await changeProjectState(database, consultant.identity, consultant.project.id, "open", closedProject.recordVersion);
  const replacement = await storeSyntheticEvidence(consultant, consultant.project, "Updated work order.",
    evidence.documentId, 2);
  await database.query("UPDATE evidence_versions SET state = 'withdrawn' WHERE id = $1", [replacement.evidenceId]);

  const { findings: [staleFinding] } = await (await request(assessmentPath)).json();
  assert.equal(staleFinding.evidenceCurrent, false);
  assert.equal(staleFinding.citations[0].excerpt, null);
  assert.equal(staleFinding.review.revision, 2);
  const staleKnowledge = await (await request(knowledgePath, { ...assessmentSearch, query: "work order" })).json();
  assert.equal(staleKnowledge.findings[0].sources.length, 0);
  assert.equal(staleKnowledge.report, null);
  assert.doesNotMatch(JSON.stringify(staleKnowledge), /Check the work order completion date/);
  assert.equal((await request(excerptPath)).status, 404);
  const staleReview = await request(reviewPath, { ...decision, previousRevision: 2 });
  assert.equal(staleReview.status, 409);
  assert.equal((await staleReview.json()).error, "assessment_evidence_stale");
});

test("report versions retain editable narrative, exclude rejected findings and require a current approved issue", async () => {
  const consultant = await provisionPrivateProject();
  const anotherConsultant = await provisionPrivateProject();
  const projectId = consultant.project.id;
  const { evidenceId } = await storeSyntheticEvidence(consultant, consultant.project, "Signed work order.");
  const task = await createAgentTask(database, consultant.identity, projectId, randomUUID(),
    { taskType: "evidence_review", evidenceVersionIds: [evidenceId] }, { tokens: "100", costGbp: "0.01" });
  const assessmentId = randomUUID();
  const includedFinding = randomUUID();
  const rejectedFinding = randomUUID();
  // Represents output from an independent, qualified producer. The current
  // synthetic worker cannot set the official-use flag.
  await database.transaction(async (transaction) => {
    await transaction.query("UPDATE agent_tasks SET state = 'running' WHERE id = $1", [task.id]);
    await transaction.query(
      `INSERT INTO project_assessments (id, consultant_id, client_workspace_id, project_id, task_id, title, official_use_eligible)
       VALUES ($1, $2, $3, $4, $5, 'Work-order assessment test', true)`,
      [assessmentId, consultant.accountId, consultant.workspace.id, projectId, task.id],
    );
    await transaction.query(
      `INSERT INTO assessment_findings (id, consultant_id, project_id, assessment_id, position, criterion_reference,
         title, outcome, interpretation, action)
       VALUES ($1, $2, $3, $4, 1, 'O03', 'Work-order closure', 'unknown', 'Original proposed wording.', 'Verify work order.'),
         ($5, $2, $3, $4, 2, 'O03', 'Rejected title fixture', 'unknown', 'Rejected interpretation fixture.', 'Rejected action fixture.')`,
      [includedFinding, consultant.accountId, projectId, assessmentId, rejectedFinding],
    );
    await transaction.query(
      `INSERT INTO assessment_citations (finding_id, chunk_id, consultant_id, project_id)
       SELECT finding.id, chunk.id, finding.consultant_id, finding.project_id
       FROM assessment_findings AS finding CROSS JOIN retrieval_chunks AS chunk
       WHERE finding.assessment_id = $1 AND chunk.evidence_version_id = $2`,
      [assessmentId, evidenceId],
    );
    await transaction.query("UPDATE agent_tasks SET state = 'succeeded' WHERE id = $1", [task.id]);
  });

  const identities = { owner: consultant.identity, other: anotherConsultant.identity, admin: administratorIdentity };
  const origin = "https://cliath.example";
  const router = createApiRouter({ database, applicationOrigin: origin, verifyIdentity: async (token) => identities[token] ?? null });
  const assessmentPath = `/api/projects/${projectId}/assessments/${assessmentId}`;
  const reportPath = `${assessmentPath}/report`;
  function request(path, method = "GET", body, actor = "owner") {
    return router(new Request(`${origin}${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${actor}`, Origin: origin, "Content-Type": "application/json" },
    }));
  }
  async function recordReview(findingId, decision, note, previousRevision) {
    const response = await request(`${assessmentPath}/findings/${findingId}/review`, "POST",
      { decision, note, previousRevision, reviewDate: "2026-12-08" });
    assert.equal(response.status, 201);
  }
  await recordReview(includedFinding, "accepted-with-amendment", "Approved replacement wording.", 0);
  await recordReview(rejectedFinding, "rejected", "The evidence does not support it.", 0);

  const firstResponse = await request(reportPath, "POST", { previousVersion: 0 });
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();
  assert.equal(first.sections.length, 32);
  assert.match(JSON.stringify(first.sections), /Approved replacement wording/);
  assert.doesNotMatch(JSON.stringify(first.sections), /Original proposed wording|Rejected title fixture|Rejected action fixture/);
  const premature = await request(`${reportPath}/issue`, "POST", { previousVersion: 1, confirmIssue: true });
  assert.equal(premature.status, 409);
  assert.match((await premature.json()).message, /Complete document control/);

  const draftNarrative = "Manual client wording <draft>";
  const editedResponse = await request(`${reportPath}/section`, "PATCH",
    { previousVersion: 1, index: 0, body: draftNarrative });
  assert.equal(editedResponse.status, 201);
  assert.equal((await request(`${reportPath}/section`, "PATCH", { previousVersion: 1, index: 0, body: "Stale" })).status, 409);

  const controlledResponse = await request(`${reportPath}/document-control`, "PATCH", {
    previousVersion: 2, fields: { approvedBy: "Synthetic account", qaBy: "Synthetic quality reviewer" },
  });
  assert.equal(controlledResponse.status, 201);
  const controlled = await controlledResponse.json();
  assert.equal(controlled.sections[0].body, draftNarrative);
  assert.equal((await request(`${reportPath}/issue`, "POST", { previousVersion: 3, confirmIssue: false })).status, 400);
  const issuedResponse = await request(`${reportPath}/issue`, "POST", { previousVersion: 3, confirmIssue: true });
  assert.equal(issuedResponse.status, 201);
  const issued = await issuedResponse.json();
  assert.equal(issued.status, "issued");
  assert.equal(issued.version, 4);
  assert.equal(issued.issuedBy, "Synthetic account");
  assert.equal((await request(`${reportPath}/section`, "PATCH", { previousVersion: 4, index: 0, body: "Rewrite" })).status, 409);

  const exportPath = `${reportPath}/versions/${issued.id}/file`;
  const pdf = await request(`${exportPath}/pdf`);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("cache-control"), "no-store");
  assert.match(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString(), /^%PDF-/);
  const html = await (await request(`${exportPath}/html`)).text();
  assert.match(html, /Manual client wording &lt;draft&gt;/);
  assert.match(html, /#source-/);
  assert.equal((await request(`${exportPath}/pdf`, "GET", undefined, "other")).status, 404);
  assert.equal((await request(`${exportPath}/pdf`, "GET", undefined, "admin")).status, 403);
  await assert.rejects(database.query(
    "UPDATE assessment_report_versions SET sections = '[]' WHERE id = $1", [issued.id],
  ), /immutable|Append|cannot/i);

  await recordReview(includedFinding, "accepted-with-amendment", "New approved wording.", 1);
  const staleDraftFile = `${reportPath}/versions/${controlled.id}/file/json`;
  assert.equal((await request(staleDraftFile)).status, 409);
  const pastIssue = await (await request(`${exportPath}/json`)).json();
  assert.deepEqual(pastIssue, issued);
  const refreshed = await request(reportPath, "POST", { previousVersion: 4 });
  assert.equal(refreshed.status, 201);
  const newDraft = await refreshed.json();
  assert.equal(newDraft.documentControl.approvedBy, "");
  assert.match(JSON.stringify(newDraft.sections), /New approved wording/);
  assert.doesNotMatch(JSON.stringify(newDraft.sections), /Approved replacement wording|Manual client wording/);
});

test("authenticated API requests use database ownership and keep admin responses private", async () => {
  const consultant = await provisionPrivateProject();
  const otherConsultant = await provisionPrivateProject();

  const router = createApiRouter({
    database,
    applicationOrigin: "https://cliath.example",
    verifyIdentity: async (token) => {
      if (token === "synthetic-consultant") return consultant.identity;
      if (token === "synthetic-admin") return administratorIdentity;
      return null;
    },
  });

  function sendRequest(path, method = "GET", body, token = "synthetic-consultant", origin = "https://cliath.example") {
    return router(new Request(`https://cliath.example/api/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Origin: origin, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
  }

  assert.equal((await sendRequest("workspaces", "GET", undefined, "invalid")).status, 401);
  assert.equal((await sendRequest("account", "GET", undefined, "invalid")).status, 401);
  assert.deepEqual(await (await sendRequest("account")).json(), { role: "consultant" });
  assert.deepEqual(await (await sendRequest("account", "GET", undefined, "synthetic-admin")).json(),
    { role: "administrator" });

  const browserAccountUrl = "https://cliath.example/api/account";
  const browserAccount = await router(new Request(browserAccountUrl, {
    headers: { "X-Cliath-Authorization": "Bearer synthetic-consultant" },
  }));
  assert.deepEqual(await browserAccount.json(), { role: "consultant" });

  const invalidBrowserAccount = await router(new Request(browserAccountUrl, {
    headers: {
      Authorization: "Bearer synthetic-admin",
      "X-Cliath-Authorization": "Bearer invalid",
    },
  }));
  assert.equal(invalidBrowserAccount.status, 401);

  assert.equal((await sendRequest("workspaces", "POST", { clientName: "Rejected" },
    "synthetic-consultant", "https://other.example")).status, 403);

  const forgedOwner = await sendRequest("workspaces", "POST", {
    clientName: "Rejected owner", consultantId: otherConsultant.accountId,
  });
  assert.equal(forgedOwner.status, 400);

  assert.equal((await sendRequest(`projects/${otherConsultant.project.id}`)).status, 404);
  assert.equal((await sendRequest(`projects/${consultant.project.id}/memory`, "POST", {
    content: "PRIVATE_API_CANARY",
  })).status, 201);

  const adminOverview = await sendRequest("admin/consultants", "GET", undefined, "synthetic-admin");
  assert.equal(adminOverview.status, 200);
  assert.equal((await adminOverview.text()).includes("PRIVATE_API_CANARY"), false);

  const adminMemory = await sendRequest(`projects/${consultant.project.id}/memory`,
    "GET", undefined, "synthetic-admin");
  assert.equal(adminMemory.status, 403);

  const disabledTask = await sendRequest(`projects/${consultant.project.id}/tasks`, "POST", {
    taskType: "project_question", question: "Do not execute paid work",
  });
  assert.equal(disabledTask.status, 503);
});

test("development fixture bootstrap preserves an existing suspension on repeated runs", async () => {
  const fixtureDatabase = new PGlite({ extensions: { vector, pgcrypto } });
  const newAccounts = developmentAccounts([{
    subject: "synthetic-cliath-development-consultant",
    email: "development-consultant@example.invalid",
    displayName: "Development Consultant",
    role: "consultant",
  }]);
  try {
    const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
    const files = await readdir(migrationRoot, { withFileTypes: true });
    for (const file of files.filter((entry) => entry.isDirectory()).sort((left, right) => left.name.localeCompare(right.name))) {
      await fixtureDatabase.exec(await readFile(new URL(`${file.name}/migration.sql`, migrationRoot), "utf8"));
    }

    const seeded = await provisionDevelopmentFixtures(fixtureDatabase, newAccounts);
    assert.deepEqual(seeded.accountStates, [{ role: "consultant", state: "active" }]);
    await fixtureDatabase.query("UPDATE user_accounts SET state = 'suspended' WHERE identity_subject = $1",
      [newAccounts[0].subject]);
    const repeated = await provisionDevelopmentFixtures(fixtureDatabase, newAccounts);
    assert.deepEqual(repeated.accountStates, [{ role: "consultant", state: "suspended" }]);
    assert.equal((await fixtureDatabase.query("SELECT count(*)::int FROM agent_template_releases")).rows[0].count, 1);

    await fixtureDatabase.exec(`
      CREATE ROLE cliath_web_test LOGIN NOINHERIT;
      GRANT cliath_application TO cliath_web_test WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
    `);
    await fixtureDatabase.transaction(async (transaction) => {
      await transaction.query("SET LOCAL SESSION AUTHORIZATION cliath_web_test");
      const privileges = await transaction.query(
        "SELECT pg_has_role(current_user, 'cliath_application', 'USAGE') AS inherited, " +
        "pg_has_role(current_user, 'cliath_worker', 'SET') AS can_use_worker_role",
      );
      assert.deepEqual(privileges.rows[0], { inherited: false, can_use_worker_role: false });
      await transaction.query("SET LOCAL ROLE cliath_application");
      assert.equal((await transaction.query("SELECT current_user AS login")).rows[0].login, "cliath_application");
    });
  } finally {
    await fixtureDatabase.close();
  }
});
