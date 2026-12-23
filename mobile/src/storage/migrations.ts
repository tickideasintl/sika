import type { SqliteExecutor } from "./sqlite-adapter";

const migrations = [{
  version: 1,
  sql: `
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      currency TEXT NOT NULL,
      createdAt TEXT NOT NULL
    ) STRICT;

    CREATE TABLE accounts (
      id TEXT PRIMARY KEY NOT NULL,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      accountClass TEXT NOT NULL CHECK (accountClass IN ('asset', 'liability')),
      openingBalanceMinor INTEGER NOT NULL CHECK (openingBalanceMinor >= 0),
      createdAt TEXT NOT NULL,
      UNIQUE (workspaceId, id)
    ) STRICT;

    CREATE TABLE transactions (
      id TEXT PRIMARY KEY NOT NULL,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      accountId TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'giving')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'cleared', 'reconciled')),
      amountMinor INTEGER NOT NULL CHECK (amountMinor > 0),
      grossIncomeAmountMinor INTEGER CHECK (grossIncomeAmountMinor > 0),
      date TEXT NOT NULL,
      category TEXT,
      notes TEXT,
      tags TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      UNIQUE (workspaceId, id),
      FOREIGN KEY (workspaceId, accountId) REFERENCES accounts(workspaceId, id) ON DELETE NO ACTION
    ) STRICT;

    CREATE TABLE allocation_plans (
      id TEXT PRIMARY KEY NOT NULL,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      effectiveDate TEXT NOT NULL,
      isActive INTEGER NOT NULL CHECK (isActive IN (0, 1)),
      config TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      UNIQUE (workspaceId, id)
    ) STRICT;

    CREATE TABLE allocation_buckets (
      id TEXT PRIMARY KEY NOT NULL,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      planId TEXT NOT NULL,
      key TEXT NOT NULL,
      sortOrder INTEGER NOT NULL CHECK (sortOrder >= 0),
      config TEXT NOT NULL,
      UNIQUE (workspaceId, id),
      UNIQUE (planId, key),
      UNIQUE (planId, sortOrder),
      FOREIGN KEY (workspaceId, planId) REFERENCES allocation_plans(workspaceId, id) ON DELETE CASCADE
    ) STRICT;

    CREATE TABLE income_allocations (
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      transactionId TEXT NOT NULL,
      bucketId TEXT NOT NULL,
      amountMinor INTEGER NOT NULL CHECK (amountMinor > 0),
      PRIMARY KEY (workspaceId, transactionId, bucketId),
      FOREIGN KEY (workspaceId, transactionId) REFERENCES transactions(workspaceId, id) ON DELETE CASCADE,
      FOREIGN KEY (workspaceId, bucketId) REFERENCES allocation_buckets(workspaceId, id) ON DELETE CASCADE
    ) STRICT;

    CREATE TABLE reserve_fulfillments (
      id TEXT PRIMARY KEY NOT NULL,
      workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      transactionId TEXT NOT NULL,
      bucketId TEXT NOT NULL,
      amountMinor INTEGER NOT NULL CHECK (amountMinor > 0),
      note TEXT,
      FOREIGN KEY (workspaceId, transactionId) REFERENCES transactions(workspaceId, id) ON DELETE CASCADE,
      FOREIGN KEY (workspaceId, bucketId) REFERENCES allocation_buckets(workspaceId, id) ON DELETE CASCADE
    ) STRICT;

    CREATE INDEX transactions_by_date ON transactions(workspaceId, date DESC, createdAt DESC);
    CREATE INDEX transactions_by_account ON transactions(workspaceId, accountId, status);
    CREATE INDEX allocation_plans_by_date ON allocation_plans(workspaceId, isActive, effectiveDate DESC, createdAt DESC);
    CREATE INDEX income_allocations_by_bucket ON income_allocations(workspaceId, bucketId);
    CREATE INDEX reserve_fulfillments_by_bucket ON reserve_fulfillments(workspaceId, bucketId);
    CREATE INDEX reserve_fulfillments_by_transaction ON reserve_fulfillments(workspaceId, transactionId);
  `,
}];

export async function migrate(executor: SqliteExecutor) {
  await executor.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  await executor.withTransaction(async (tx) => {
    await tx.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY) STRICT;");
    const applied = new Set((await tx.getAll<{ version: number }>("SELECT version FROM schema_migrations")).map(({ version }) => version));
    if ([...applied].some((version) => version > migrations.length)) {
      throw new Error("This SQLite database requires a newer version of Sika");
    }
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      await tx.exec(migration.sql);
      await tx.run("INSERT INTO schema_migrations (version) VALUES (?)", migration.version);
    }
  });
}
