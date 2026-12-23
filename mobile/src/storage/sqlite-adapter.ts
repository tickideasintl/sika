import type { SQLiteDatabase } from "expo-sqlite";

export type SqliteValue = string | number | null;

export interface SqliteExecutor {
  exec(sql: string): Promise<void>;
  run(sql: string, ...params: SqliteValue[]): Promise<{ changes: number }>;
  getAll<T>(sql: string, ...params: SqliteValue[]): Promise<T[]>;
  getFirst<T>(sql: string, ...params: SqliteValue[]): Promise<T | null>;
  withTransaction<T>(execute: (tx: SqliteExecutor) => Promise<T>): Promise<T>;
}

type Connection = Omit<SqliteExecutor, "withTransaction">;

export class SerializedSqliteExecutor implements SqliteExecutor {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly connection: Connection) {}

  private enqueue<T>(execute: () => Promise<T>): Promise<T> {
    const result = this.tail.then(execute);
    this.tail = result.catch(() => undefined);
    return result;
  }

  exec(sql: string) {
    return this.enqueue(() => this.connection.exec(sql));
  }

  run(sql: string, ...params: SqliteValue[]) {
    return this.enqueue(() => this.connection.run(sql, ...params));
  }

  getAll<T>(sql: string, ...params: SqliteValue[]) {
    return this.enqueue(() => this.connection.getAll<T>(sql, ...params));
  }

  getFirst<T>(sql: string, ...params: SqliteValue[]) {
    return this.enqueue(() => this.connection.getFirst<T>(sql, ...params));
  }

  withTransaction<T>(execute: (tx: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await this.connection.exec("BEGIN IMMEDIATE");
      try {
        const result = await execute({
          ...this.connection,
          withTransaction: async () => {
            throw new Error("Nested SQLite transactions are not supported");
          },
        });
        await this.connection.exec("COMMIT");
        return result;
      } catch (error) {
        await this.connection.exec("ROLLBACK");
        throw error;
      }
    });
  }
}

export class ExpoSqliteExecutor extends SerializedSqliteExecutor {
  constructor(database: SQLiteDatabase) {
    super({
      exec: (sql) => database.execAsync(sql),
      run: (sql, ...params) => database.runAsync(sql, params),
      getAll: (sql, ...params) => database.getAllAsync(sql, params),
      getFirst: (sql, ...params) => database.getFirstAsync(sql, params),
    });
  }
}
