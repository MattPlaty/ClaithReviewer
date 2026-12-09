import { randomUUID } from "node:crypto";
import type { Database, Queryable } from "./database.ts";
import {
  requireConsultant,
  setProjectContext,
  withAccountContext,
} from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import {
  ApplicationError,
  readableDatabaseError,
  unavailableResource,
} from "./application-error.ts";
import { requireIdentifier, requireText } from "./validation.ts";

export type ProjectState = "open" | "closed" | "archived";

export interface ProjectRecord {
  id: string;
  clientWorkspaceId: string;
  name: string;
  scopeDescription: string;
  state: ProjectState;
  recordVersion: number;
  readyForManualReview: boolean;
}

export async function readProject(databaseTransaction: Queryable, projectId: string) {
  const projectLookup = await databaseTransaction.query<ProjectRecord>(
    `SELECT id, client_workspace_id AS "clientWorkspaceId", name,
       scope_description AS "scopeDescription", state, record_version AS "recordVersion",
       ready_for_manual_review AS "readyForManualReview"
     FROM projects WHERE id = $1`,
    [projectId],
  );

  return projectLookup.rows[0] ?? unavailableResource();
}

export async function listProjects(
  database: Database,
  identity: VerifiedIdentity,
  workspaceIdentifier: string,
) {
  const workspaceId = requireIdentifier(workspaceIdentifier);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);

    const workspace = await databaseTransaction.query<{ id: string }>(
      "SELECT id FROM client_workspaces WHERE id = $1",
      [workspaceId],
    );

    if (!workspace.rows[0]) {
      unavailableResource();
    }

    const projects = await databaseTransaction.query<ProjectRecord>(
      `SELECT id, client_workspace_id AS "clientWorkspaceId", name,
         scope_description AS "scopeDescription", state, record_version AS "recordVersion",
         ready_for_manual_review AS "readyForManualReview"
       FROM projects WHERE client_workspace_id = $1 ORDER BY created_at DESC, id`,
      [workspaceId],
    );

    return projects.rows;
  });
}

/** Project, agent assignment and quota increment commit or roll back together. */
export async function createProject(
  database: Database,
  identity: VerifiedIdentity,
  workspaceIdentifier: string,
  input: { name: unknown; scopeDescription?: unknown },
) {
  const workspaceId = requireIdentifier(workspaceIdentifier);
  const projectName = requireText(input.name, "Project name", 200);
  const scopeDescription = requireText(input.scopeDescription ?? "", "Scope", 8000, true);

  try {
    return await withAccountContext(database, identity, async (databaseTransaction, account) => {
      requireConsultant(account);

      const workspace = await databaseTransaction.query<{ id: string }>(
        "SELECT id FROM client_workspaces WHERE id = $1",
        [workspaceId],
      );

      if (!workspace.rows[0]) {
        unavailableResource();
      }

      const template = await databaseTransaction.query<{ id: string }>(
        `SELECT id FROM agent_template_releases
         WHERE published_at IS NOT NULL ORDER BY published_at DESC, version DESC LIMIT 1`,
      );

      if (!template.rows[0]) {
        throw new ApplicationError(503, "agent_template_unavailable", "Project setup is not configured.");
      }

      const projectId = randomUUID();
      const projectAgentId = randomUUID();

      await setProjectContext(databaseTransaction, projectId);

      await databaseTransaction.query(
        `INSERT INTO projects (id, consultant_id, client_workspace_id, name, scope_description)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, account.accountId, workspaceId, projectName, scopeDescription],
      );

      await databaseTransaction.query(
        `INSERT INTO project_agents
           (id, consultant_id, client_workspace_id, project_id, template_release_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectAgentId, account.accountId, workspaceId, projectId, template.rows[0].id],
      );

      return { ...(await readProject(databaseTransaction, projectId)), projectAgentId };
    });
  } catch (error) {
    readableDatabaseError(error);
  }
}

export async function getProject(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
) {
  const projectId = requireIdentifier(projectIdentifier);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    const project = await readProject(databaseTransaction, projectId);

    const agentLookup = await databaseTransaction.query<{
      id: string;
      templateVersion: string;
      knowledgeVersion: string;
    }>(
      `SELECT agent.id, template.version AS "templateVersion",
         template.knowledge_version AS "knowledgeVersion"
       FROM project_agents AS agent
       JOIN agent_template_releases AS template ON template.id = agent.template_release_id
       WHERE agent.project_id = $1`,
      [projectId],
    );

    return { ...project, agent: agentLookup.rows[0] ?? null };
  }, projectId);
}

export async function changeProjectState(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
  state: ProjectState,
  expectedRecordVersion: number,
) {
  const projectId = requireIdentifier(projectIdentifier);

  if (!["open", "closed", "archived"].includes(state) ||
      !Number.isSafeInteger(expectedRecordVersion) || expectedRecordVersion < 1) {
    throw new ApplicationError(400, "invalid_project_update", "The project update is invalid.");
  }

  try {
    return await withAccountContext(database, identity, async (databaseTransaction, account) => {
      requireConsultant(account);
      await readProject(databaseTransaction, projectId);

      const updatedProject = await databaseTransaction.query<{ id: string }>(
        `UPDATE projects SET state = $2, record_version = record_version + 1
         WHERE id = $1 AND record_version = $3 RETURNING id`,
        [projectId, state, expectedRecordVersion],
      );

      if (!updatedProject.rows[0]) {
        throw new ApplicationError(409, "stale_project_version", "The project changed. Reload it and try again.");
      }

      return readProject(databaseTransaction, projectId);
    }, projectId);
  } catch (error) {
    readableDatabaseError(error);
  }
}

export async function setManualReviewReadiness(database: Database, identity: VerifiedIdentity,
  projectIdentifier: string, readyForManualReview: unknown, expectedRecordVersion: unknown) {
  const projectId = requireIdentifier(projectIdentifier);
  if (typeof readyForManualReview !== "boolean" || typeof expectedRecordVersion !== "number" ||
      !Number.isSafeInteger(expectedRecordVersion) || expectedRecordVersion < 1) {
    throw new ApplicationError(400, "invalid_project_update", "Choose a preparation status and try again.");
  }

  return withAccountContext(database, identity, async (transaction, account) => {
    requireConsultant(account);
    const project = await readProject(transaction, projectId);
    if (project.state !== "open") {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before changing its preparation status.");
    }

    const updated = await transaction.query<{ id: string }>(
      `UPDATE projects SET ready_for_manual_review = $2, record_version = record_version + 1
       WHERE id = $1 AND record_version = $3 AND state = 'open' RETURNING id`,
      [projectId, readyForManualReview, expectedRecordVersion],
    );
    if (!updated.rows[0]) {
      throw new ApplicationError(409, "stale_project_version", "The project changed. Reload it and try again.");
    }

    return readProject(transaction, projectId);
  }, projectId);
}
