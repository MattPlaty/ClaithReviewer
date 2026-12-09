import type { Database, Queryable } from "./database.ts";
import { ApplicationError } from "./application-error.ts";

/** This identity must come from signature, MFA and revocation verification. */
export interface VerifiedIdentity {
  project: string;
  tenant: string;
  subject: string;
}

export interface AccountContext {
  accountId: string;
  role: "consultant" | "administrator";
}

export async function setProjectContext(
  databaseTransaction: Queryable,
  projectId: string,
): Promise<void> {
  await databaseTransaction.query(
    "SELECT set_config('cliath.project_id', $1, true)",
    [projectId],
  );
}

/**
 * LOCAL settings disappear on commit or rollback, so a pooled connection
 * cannot carry the previous consultant's authority into another request.
 */
export async function withAccountContext<Result>(
  database: Database,
  identity: VerifiedIdentity,
  operation: (databaseTransaction: Queryable, account: AccountContext) => Promise<Result>,
  projectId?: string,
): Promise<Result> {
  return database.transaction(async (databaseTransaction) => {
    await databaseTransaction.query("SET LOCAL ROLE cliath_application");
    await databaseTransaction.query(
      `SELECT
         set_config('cliath.actor_id', '', true),
         set_config('cliath.project_id', '', true)`,
    );

    const accountLookup = await databaseTransaction.query<{ account_id: string }>(
      "SELECT account_id FROM cliath_resolve_account($1, $2, $3)",
      [identity.project, identity.tenant, identity.subject],
    );

    const accountId = accountLookup.rows[0]?.account_id;

    if (!accountId) {
      throw new ApplicationError(403, "account_unavailable", "Your account is unavailable.");
    }

    await databaseTransaction.query(
      `SELECT
         set_config('cliath.actor_id', $1, true),
         set_config('cliath.project_id', $2, true)`,
      [accountId, projectId ?? ""],
    );

    const accountDetails = await databaseTransaction.query<AccountContext>(
      `SELECT id AS "accountId", role
       FROM user_accounts
       WHERE id = $1 AND state = 'active'`,
      [accountId],
    );

    if (!accountDetails.rows[0]) {
      throw new ApplicationError(403, "account_unavailable", "Your account is unavailable.");
    }

    return operation(databaseTransaction, accountDetails.rows[0]);
  });
}

export function requireConsultant(account: AccountContext): void {
  if (account.role !== "consultant") {
    throw new ApplicationError(403, "consultant_access_required", "Consultant access is required.");
  }
}

export function requireAdministrator(account: AccountContext): void {
  if (account.role !== "administrator") {
    throw new ApplicationError(403, "administrator_access_required", "Administrator access is required.");
  }
}
