// Synthetic inputs for the in-memory database test.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Database } from "../../src/server/database.ts";
import { importFramework } from "../../src/server/framework-import.ts";

const identityProject = "test-identity-project";
const identityTenant = "test-identity-tenant";
const templateVersion = "development-o03-fixture-v1";
const knowledgeVersion = "synthetic-o03-v1";
const instructions = "Development fixture for O03 work-order closure. Use only synthetic project evidence. A closed work order alone does not demonstrate that the outcome was achieved.";

interface DevelopmentAccount {
  subject: string;
  email: string;
  displayName: string;
  role: "consultant" | "administrator";
}

export function developmentAccounts(input: unknown): DevelopmentAccount[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3) {
    throw new Error("Supply between one and three previously invited development accounts.");
  }
  const subjects = new Set<string>();
  const emails = new Set<string>();
  const accounts: DevelopmentAccount[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object" || typeof entry.subject !== "string" ||
      typeof entry.email !== "string" || typeof entry.displayName !== "string" ||
      !["consultant", "administrator"].includes(entry.role)) {
      throw new Error("Each entry requires its tenant user ID, email, display name and application role.");
    }
    const subject = entry.subject.trim();
    const email = entry.email.trim().toLowerCase();
    const displayName = entry.displayName.trim();
    if (!subject || subject.length > 128 || !/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 320 ||
      !displayName || displayName.length > 200 || subjects.has(subject) || emails.has(email)) {
      throw new Error("Use distinct development account IDs and email addresses, with a valid display name.");
    }
    subjects.add(subject);
    emails.add(email);
    accounts.push({ subject, email, displayName, role: entry.role });
  }
  if (accounts.filter((account) => account.role === "administrator").length > 1) {
    throw new Error("Only one administrator belongs in this development exercise.");
  }
  return accounts;
}

export async function provisionDevelopmentFixtures(database: Database, accounts: DevelopmentAccount[]) {
  const frameworkDirectory = fileURLToPath(new URL("../../framework/", import.meta.url));
  const { releaseId } = await importFramework(database, frameworkDirectory);
  return database.transaction(async (transaction) => {
    await transaction.query("SELECT pg_advisory_xact_lock(20261207, 1)");
    const publishedTemplates = await transaction.query<{ version: string }>(
      "SELECT version FROM agent_template_releases WHERE published_at IS NOT NULL",
    );
    if (publishedTemplates.rows.some((template) => template.version !== templateVersion)) {
      throw new Error("A different published agent template already exists in this database.");
    }

    await transaction.query(
      `INSERT INTO agent_template_releases (
         id, version, framework_release_id, knowledge_version, instructions, published_at
       ) VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT (version) DO NOTHING`,
      [randomUUID(), templateVersion, releaseId, knowledgeVersion, instructions],
    );
    const template = await transaction.query<{ matches: boolean }>(
      `SELECT (framework_release_id = $2 AND knowledge_version = $3
          AND instructions = $4 AND published_at IS NOT NULL) AS matches
       FROM agent_template_releases WHERE version = $1`,
      [templateVersion, releaseId, knowledgeVersion, instructions],
    );
    if (template.rows[0]?.matches !== true) {
      throw new Error("The existing development template has different contents or release state.");
    }

    const accountStates = [];
    for (const account of accounts) {
      await transaction.query(
        `INSERT INTO user_accounts (
           id, identity_project, identity_tenant, identity_subject, email, display_name, role, state,
           maximum_open_projects
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8)
         ON CONFLICT (identity_project, identity_tenant, identity_subject) DO NOTHING`,
        [randomUUID(), identityProject, identityTenant, account.subject, account.email,
          account.displayName, account.role, account.role === "consultant" ? 2 : 0],
      );
      const stored = await transaction.query<{ role: string; email: string; state: string }>(
        `SELECT role, email, state FROM user_accounts
         WHERE identity_project = $1 AND identity_tenant = $2 AND identity_subject = $3`,
        [identityProject, identityTenant, account.subject],
      );
      if (stored.rows[0]?.role !== account.role || stored.rows[0]?.email !== account.email) {
        throw new Error("An existing application account has a different role or email.");
      }
      accountStates.push({ role: account.role, state: stored.rows[0].state });
    }
    return { templateVersion, accountStates };
  });
}
