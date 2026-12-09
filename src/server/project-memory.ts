import { randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import { readProject } from "./project-service.ts";
import { requireIdentifier, requireText } from "./validation.ts";

interface MemoryEntry {
  id: string;
  kind: string;
  content: string;
  createdAt: Date;
}

export async function readProjectMemory(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
) {
  const projectId = requireIdentifier(projectIdentifier);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    await readProject(databaseTransaction, projectId);

    const memory = await databaseTransaction.query<MemoryEntry>(
      `SELECT id, kind, content, created_at AS "createdAt"
       FROM project_memory_entries WHERE project_id = $1
       ORDER BY sequence DESC LIMIT 100`,
      [projectId],
    );

    return memory.rows.reverse();
  }, projectId);
}

/** Consultants can add their own messages; an API caller cannot forge agent output. */
export async function appendProjectMessage(
  database: Database,
  identity: VerifiedIdentity,
  projectIdentifier: string,
  message: unknown,
) {
  const projectId = requireIdentifier(projectIdentifier);
  const content = requireText(message, "Message", 16000);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);
    const project = await readProject(databaseTransaction, projectId);

    if (project.state !== "open") {
      throw new ApplicationError(409, "project_not_open", "Reopen the project before adding work.");
    }

    const insertedMessage = await databaseTransaction.query<MemoryEntry>(
      `INSERT INTO project_memory_entries
         (id, consultant_id, client_workspace_id, project_id, project_agent_id, kind, content)
       SELECT $1, agent.consultant_id, agent.client_workspace_id,
         agent.project_id, agent.id, 'consultant_message', $3
       FROM project_agents AS agent WHERE agent.project_id = $2
       RETURNING id, kind, content, created_at AS "createdAt"`,
      [randomUUID(), projectId, content],
    );

    if (!insertedMessage.rows[0]) {
      throw new ApplicationError(503, "project_agent_unavailable", "The project agent is unavailable.");
    }

    return insertedMessage.rows[0];
  }, projectId);
}
