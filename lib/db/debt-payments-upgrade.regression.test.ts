import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

// Upgrades a database of its own, so it can hold debts from before the setting
// existed. The services bind to DATABASE_URL on import, so they load after it
// points at that database.
const LAST_BEFORE_SETTING = "0048_stewardship_allocations";
const migrations = path.join(process.cwd(), "db/migrations");
const june = { startDate: "2026-06-01", endDate: "2026-06-30" };

describe(
  "upgrading debts that predate the payments setting",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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
      const last = journal.entries.findIndex(
        ({ tag }: { tag: string }) => tag === LAST_BEFORE_SETTING,
      );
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

    it("keeps their totals until the user turns it on", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query(`
          insert into users (id, name, email) values ('u', 'Upgrade', 'upgrade@example.com');
          insert into workspaces (id, user_id, name, type, currency, is_default)
            values ('w', 'u', 'Personal', 'personal', 'GBP', true);
          insert into debts_credits (id, user_id, workspace_id, name, debt_type, current_balance)
            values ('d', 'u', 'w', 'Card', 'credit_card', 800);
          insert into debt_payments (id, debt_id, user_id, amount, paid_at)
            values ('p', 'd', 'u', 200, '2026-06-15');
          insert into transactions (id, user_id, workspace_id, type, amount, category, date)
            values ('t', 'u', 'w', 'expense', 200, 'Card payment', '2026-06-15');
        `);
        const debtColumns = async () =>
          (await client.query("select * from debts_credits")).rows.map((row) => {
            const { payments_in_transactions: setting, ...rest } = row;
            return { setting, rest };
          });
        const [old] = await debtColumns();
        assert.equal(old.setting, undefined, "the old schema has no setting");

        await migrate(drizzle(client), { migrationsFolder: migrations });
        assert.deepEqual(await debtColumns(), [{ setting: false, rest: old.rest }]);
      } finally {
        await client.end();
      }

      const { db } = await import("@/db/client");
      endPool = () => db.$client.end();
      const { getAnalytics } = await import("./analytics");
      const debtsService = await import("./debts-credits");
      const expenses = async () => (await getAnalytics("w", "custom", june)).totalExpenses;

      assert.equal(await expenses(), 400, "the same total as before the upgrade");
      await debtsService.update("w", "d", { paymentsInTransactions: true });
      assert.equal(await expenses(), 200, "past payments included");
      await debtsService.update("w", "d", { paymentsInTransactions: false });
      assert.equal(await expenses(), 400);
      assert.equal((await debtsService.getById("w", "d")).currentBalance, "800.00");
    });
  },
);
