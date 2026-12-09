import pg from "pg";
import type { Database, Queryable, SqlParameter } from "./database.ts";

/** A bounded pool prevents each web instance from opening unlimited connections. */
export function connectDatabase(connectionString: string) {
  const connectionPool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });

  connectionPool.on("error", () => {
    console.error("cliath.database_pool_error");
  });

  function queryInterface(connection: Pick<pg.Pool, "query">): Queryable {
    return {
      async query<ResultRow>(statement: string, parameters: SqlParameter[] = []) {
        const queryResult = await connection.query(statement, parameters);
        return { rows: queryResult.rows as ResultRow[] };
      },
    };
  }

  const database: Database = {
    ...queryInterface(connectionPool),

    async transaction(operation) {
      const connection = await connectionPool.connect();
      let discardConnection = false;

      try {
        await connection.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        const result = await operation(queryInterface(connection));
        await connection.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await connection.query("ROLLBACK");
        } catch {
          discardConnection = true;
        }

        throw error;
      } finally {
        connection.release(discardConnection);
      }
    },
  };

  return { database, close: () => connectionPool.end() };
}
