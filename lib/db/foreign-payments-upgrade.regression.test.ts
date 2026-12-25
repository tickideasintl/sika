import assert from "node:assert/strict";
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
const LAST_BEFORE = "0049_debt_payments_in_transactions";
const migrations = path.join(process.cwd(), "db/migrations");
const june = { startDate: "2026-06-01", endDate: "2026-06-30" };

describe(
  "upgrading books that predate payments in other currencies",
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

    it("changes no stored row, balance, report or net worth", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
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
          insert into transactions (id, user_id, workspace_id, account_id, amount, date, type, category, status)
            select 't' || n, 'u', 'w', case when n % 5 = 0 then 'wise' when n % 7 = 0 then null else 'bank' end,
              (n * 7.13 + 0.01)::numeric(10, 2), date '2026-04-01' + (n % 91),
              (array['income', 'expense', 'giving'])[1 + n % 3]::transaction_type, 'Category ' || n % 4,
              (array['cleared', 'pending', 'reconciled'])[1 + n % 11 % 3]::transaction_status
            from generate_series(1, 300) n;
        `);

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const { getAnalytics } = await import("./analytics");
        const accounts = await import("./financial-accounts");
        const { getNetWorthSummary } = await import("./net-worth");
        const { sumByTypeAndCategory } = await import("./transactions");
        const totals = async () => ({
          month: await getAnalytics("w", "custom", june),
          quarter: await getAnalytics("w", "custom", { startDate: "2026-04-01", endDate: "2026-06-30" }),
          categories: (await sumByTypeAndCategory("w", june.startDate, june.endDate))
            .sort((a, b) => `${a.type}${a.category}`.localeCompare(`${b.type}${b.category}`)),
          bank: await accounts.getById("w", "bank"),
          wise: await accounts.getById("w", "wise"),
          netWorth: await getNetWorthSummary("w"),
        });
        const rows = async () => (await client.query("select * from transactions order by id")).rows;
        const storage = async () =>
          (await client.query("select pg_relation_filenode('transactions') as node")).rows[0].node;

        // Reports now read the VAT columns, which this database does not have yet. It borrows
        // empty ones while the figures are read, and gives them back before anything is compared.
        await client.query(`
          alter table transactions add column vat_amount numeric(10, 2), add column vat_settlement boolean default false not null;
          alter table workspaces add column vat_start_date date, add column vat_opening_balance numeric(14, 2) default '0' not null;
        `);
        const totalsBefore = await withRefundMark(client, totals);
        await client.query(`
          alter table transactions drop column vat_amount, drop column vat_settlement;
          alter table workspaces drop column vat_start_date, drop column vat_opening_balance;
        `);
        const [rowsBefore, storageBefore] = [await rows(), await storage()];
        assert.ok(totalsBefore.month.totalExpenses > 0 && totalsBefore.month.totalIncome > 0);
        assert.equal("original_currency" in rowsBefore[0], false);

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await totals(), totalsBefore);
        assert.deepEqual(
          await rows(),
          rowsBefore.map((row) => ({
            ...row,
            original_currency: null, original_amount: null, fee_amount: null,
            vat_amount: null, vat_settlement: false,
            project_id: null, project_cost_id: null,
            rebill_vat_mode: null, rebill_vat_rate_basis_points: null, is_refund: false,
          })),
        );
        assert.equal(await storage(), storageBefore, "the table is not rewritten");
      } finally {
        await client.end();
      }
    });
  },
);
