import { randomUUID } from "node:crypto";
import type { Database } from "./database.ts";
import { requireConsultant, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { requireText } from "./validation.ts";

export interface ClientWorkspace {
  id: string;
  clientName: string;
  description: string;
  createdAt: Date;
}

export async function listClientWorkspaces(database: Database, identity: VerifiedIdentity) {
  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);

    const workspaces = await databaseTransaction.query<ClientWorkspace>(
      `SELECT id, client_name AS "clientName", description, created_at AS "createdAt"
       FROM client_workspaces
       WHERE consultant_id = $1
       ORDER BY created_at DESC, id`,
      [account.accountId],
    );

    return workspaces.rows;
  });
}

export async function createClientWorkspace(
  database: Database,
  identity: VerifiedIdentity,
  input: { clientName: unknown; description?: unknown },
) {
  const clientName = requireText(input.clientName, "Client name", 200);
  const description = requireText(input.description ?? "", "Description", 4000, true);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireConsultant(account);

    const newWorkspace = await databaseTransaction.query<ClientWorkspace>(
      `INSERT INTO client_workspaces (id, consultant_id, client_name, description)
       VALUES ($1, $2, $3, $4)
       RETURNING id, client_name AS "clientName", description, created_at AS "createdAt"`,
      [randomUUID(), account.accountId, clientName, description],
    );

    return newWorkspace.rows[0];
  });
}
