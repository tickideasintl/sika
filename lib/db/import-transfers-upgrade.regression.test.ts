import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withRefundMark } from "./borrowed-columns.fixture";

// Upgrades a database of its own, so the reports can be read on both sides of the
// migration. The services bind to DATABASE_URL on import, so they load after it
// points at that database.
const LAST_BEFORE = "0051_vat_basics";
const migrations = path.join(process.cwd(), "db/migrations");
const june = { startDate: "2026-06-01", endDate: "2026-06-30" };

describe(
  "upgrading books that predate imported transfers",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_transfer_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
    let admin: pg.Client;
    let folder: string;
    let endPool: (() => Promise<void>) | undefined;

    before(async () => {
      admin = new pg.Client({ connectionString: originalUrl });
      await admin.connect();
      await admin.query(`create database ${databaseName}`);
      const url = new URL(originalUrl);
      url.pathname = `/${databaseName}`;
      process.env.DATABASE_URL = url.toString();

      folder = await mkdtemp(path.join(tmpdir(), "sika-migrations-"));
      await cp(migrations, folder, { recursive: true });
      const journalPath = path.join(folder, "meta/_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8"));
      const last = journal.entries.findIndex(({ tag }: { tag: string }) => tag === LAST_BEFORE);
      assert.ok(last > 0 && last < journal.entries.length - 1);
      journal.entries.length = last + 1;
      await writeFile(journalPath, JSON.stringify(journal));
    });

    after(async () => {
      await endPool?.();
      process.env.DATABASE_URL = originalUrl;
      await admin.query(`drop database if exists ${databaseName}`);
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    });

    it("changes no total or transfer, and still skips files imported before", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        // How earlier versions identified a row with a bank reference.
        const fingerprint = createHash("sha256").update("bank|external:ref-1|0").digest("hex");
        await client.query(`
          insert into users (id, name, email) values ('u', 'Upgrade', 'upgrade@example.com');
          insert into workspaces (id, user_id, name, type, currency, is_default)
            values ('w', 'u', 'Business', 'business', 'GBP', true);
          insert into financial_accounts
            (id, user_id, workspace_id, name, account_class, account_type, currency, opening_balance, opening_date)
            values ('bank', 'u', 'w', 'Bank', 'asset', 'checking', 'GBP', 1000, '2026-05-01'),
                   ('wise', 'u', 'w', 'Wise', 'asset', 'checking', 'GBP', 0, '2026-05-01');
          insert into account_transfers (id, user_id, workspace_id, from_account_id, to_account_id, amount, date)
            values ('x', 'u', 'w', 'bank', 'wise', 400, '2026-06-09');
          insert into transactions
            (id, user_id, workspace_id, account_id, amount, date, type, category, status, import_fingerprint)
            values ('t', 'u', 'w', 'bank', 25, '2026-06-12', 'expense', 'Post', 'cleared', '${fingerprint}');
        `);
        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const { getAnalytics } = await import("./analytics");
        const accounts = await import("./financial-accounts");
        const { getNetWorthSummary } = await import("./net-worth");
        const { importRows, reviewImport } = await import("./transactions");
        const read = async () => ({
          month: await getAnalytics("w", "custom", june),
          bank: await accounts.getById("w", "bank"),
          wise: await accounts.getById("w", "wise"),
          netWorth: await getNetWorthSummary("w"),
          transactions: (await client.query("select * from transactions")).rows,
        });
        const transfers = async () => (await client.query("select * from account_transfers")).rows;
        const [before, transfersBefore] = [await withRefundMark(client, read), await transfers()];
        assert.equal("from_import_fingerprint" in transfersBefore[0], false);

        await migrate(drizzle(client), { migrationsFolder: migrations });

        const after = {
          ...before,
          transactions: before.transactions.map((row) => ({
            ...row, project_id: null, project_cost_id: null, rebill_vat_mode: null, rebill_vat_rate_basis_points: null,
          })),
        };
        assert.deepEqual(await read(), after);
        assert.deepEqual(await transfers(), transfersBefore.map((row) => (
          { ...row, from_import_fingerprint: null, to_import_fingerprint: null })));
        const row = {
          lineNumber: 2, amount: 25, date: "2026-06-12", type: "expense" as const, category: "Uncategorized",
          payee: null, notes: null, tags: [], externalId: "ref-1",
        };
        assert.deepEqual(await reviewImport("w", "bank", [row]), { ready: 0, duplicateLineNumbers: [2] });
        assert.deepEqual((await importRows("w", "bank", [row], "GBP")).importedIds, []);
        assert.deepEqual(await read(), after);
      } finally {
        await client.end();
      }
    });
  },
);
