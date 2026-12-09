/** Values are always passed separately from SQL text to prevent SQL injection. */
export type SqlParameter = string | number | boolean | null;

export interface Queryable {
  query<ResultRow>(
    statement: string,
    parameters?: SqlParameter[],
  ): Promise<{ rows: ResultRow[] }>;
}

export interface Database extends Queryable {
  transaction<Result>(
    operation: (databaseTransaction: Queryable) => Promise<Result>,
  ): Promise<Result>;
}
