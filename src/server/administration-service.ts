import type { Database } from "./database.ts";
import { requireAdministrator, withAccountContext } from "./access-context.ts";
import type { VerifiedIdentity } from "./access-context.ts";
import { ApplicationError } from "./application-error.ts";
import { requireIdentifier, requireNonnegativeInteger } from "./validation.ts";

interface ConsultantUsage {
  id: string;
  email: string;
  displayName: string;
  state: string;
  maximumOpenProjects: number;
  openProjectCount: number;
  totalReservedTokens: string;
  consumedTokens: string;
  consumedCostGbp: string;
}

/** This query intentionally never joins private workspaces, files or memory. */
export async function listConsultantUsage(database: Database, identity: VerifiedIdentity) {
  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireAdministrator(account);

    const consultants = await databaseTransaction.query<ConsultantUsage>(
      `SELECT account.id, account.email, account.display_name AS "displayName",
         account.state, account.maximum_open_projects AS "maximumOpenProjects",
         account.open_project_count AS "openProjectCount",
         coalesce(usage.reserved_tokens, 0)::text AS "totalReservedTokens",
         coalesce(usage.consumed_tokens, 0)::text AS "consumedTokens",
         coalesce(usage.consumed_cost, 0)::text AS "consumedCostGbp"
       FROM user_accounts AS account
       LEFT JOIN (
         SELECT consultant_id,
           sum(tokens) FILTER (WHERE kind = 'reserved') AS reserved_tokens,
           sum(tokens) FILTER (WHERE kind = 'consumed') AS consumed_tokens,
           sum(cost_gbp) FILTER (WHERE kind = 'consumed') AS consumed_cost
         FROM usage_events GROUP BY consultant_id
       ) AS usage ON usage.consultant_id = account.id
       WHERE account.role = 'consultant' ORDER BY account.display_name, account.id`,
    );

    return consultants.rows;
  });
}

export async function setProjectAllowance(
  database: Database,
  identity: VerifiedIdentity,
  accountIdentifier: string,
  requestedAllowance: unknown,
) {
  const accountId = requireIdentifier(accountIdentifier);
  const allowance = requireNonnegativeInteger(requestedAllowance);

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireAdministrator(account);

    await databaseTransaction.query(
      "SELECT cliath_set_project_allowance($1, $2)",
      [accountId, allowance],
    );

    return { accountId, maximumOpenProjects: allowance };
  });
}

export async function setConsultantState(
  database: Database,
  identity: VerifiedIdentity,
  accountIdentifier: string,
  requestedState: unknown,
) {
  const accountId = requireIdentifier(accountIdentifier);

  if (!["invited", "active", "suspended"].includes(String(requestedState))) {
    throw new ApplicationError(400, "invalid_account_state", "The account state is invalid.");
  }

  return withAccountContext(database, identity, async (databaseTransaction, account) => {
    requireAdministrator(account);

    await databaseTransaction.query(
      'SELECT cliath_set_account_state($1, $2::"AccountState")',
      [accountId, String(requestedState)],
    );

    return { accountId, state: requestedState };
  });
}
