import { DatabaseSync } from "node:sqlite";
import { SerializedSqliteExecutor, type SqliteValue } from "./sqlite-adapter";

export class NodeSqliteExecutor extends SerializedSqliteExecutor {
  constructor(private readonly database = new DatabaseSync(":memory:")) {
    super({
      exec: async (sql) => database.exec(sql),
      run: async (sql, ...params) => ({ changes: Number(database.prepare(sql).run(...params).changes) }),
      getAll: async <T>(sql: string, ...params: SqliteValue[]) => database.prepare(sql).all(...params).map((row) => ({ ...row }) as T),
      getFirst: async <T>(sql: string, ...params: SqliteValue[]) => {
        const row = database.prepare(sql).get(...params);
        return row ? { ...row } as T : null;
      },
    });
  }

  close() {
    this.database.close();
  }
}
