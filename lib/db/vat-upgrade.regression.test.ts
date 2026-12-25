import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withBilledCostVat } from "./borrowed-columns.fixture";

// Upgrades a database of its own, so the reports can be read on both sides of the
// migration. The services bind to DATABASE_URL on import, so they load after it
// points at that database.
const LAST_BEFORE = "0050_foreign_payments";
const migrations = path.join(process.cwd(), "db/migrations");
const june = { startDate: "2026-06-01", endDate: "2026-06-30" };

describe(
  "upgrading books that predate VAT",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_vat_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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

    it("changes no stored row, balance, report, budget, reserve or client total", async () => {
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
          insert into clients (id, user_id, workspace_id, name) values ('c', 'u', 'w', 'Client');
          insert into budgets (id, user_id, workspace_id, category, amount, period, start_date, end_date, type)
            values ('b', 'u', 'w', 'Category 1', 5000, 'quarterly', '2026-04-01', '2026-06-30', 'expense');
          insert into transactions (id, user_id, workspace_id, account_id, client_id, amount, date, type, category,
              status, original_currency, original_amount, fee_amount)
            select 't' || n, 'u', 'w', case when n % 5 = 0 then 'wise' when n % 7 = 0 then null else 'bank' end,
              case when n % 3 = 1 and n % 2 = 0 then 'c' end,
              (n * 7.13 + 0.01)::numeric(10, 2), date '2026-04-01' + (n % 91),
              (array['income', 'expense', 'giving'])[1 + n % 3]::transaction_type, 'Category ' || n % 4,
              (array['cleared', 'pending', 'reconciled'])[1 + n % 11 % 3]::transaction_status,
              case when n % 10 = 1 then 'USD' end, case when n % 10 = 1 then n * 9.5 end,
              case when n % 10 = 1 then 1.25 end
            from generate_series(1, 300) n;
          insert into allocation_plan_versions (id, user_id, workspace_id, name, effective_date, income_basis)
            values ('p', 'u', 'w', 'Tithe', '2026-04-01', 'net');
          insert into allocation_buckets (id, workspace_id, plan_version_id, key, name, basis_points, sort_order, is_tithe, is_giving_reserve)
            values ('tithe', 'w', 'p', 'tithe', 'Tithe', 1000, 0, true, true);
          insert into income_allocations (id, workspace_id, source_transaction_id, plan_version_id, bucket_id, entry_type,
              amount_minor, currency, basis_points_applied, effective_date)
            select 'a' || id, 'w', id, 'p', 'tithe', 'allocation', round(amount * 10), 'GBP', 1000, date
            from transactions where type = 'income' and status <> 'pending';
        `);

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const { getAnalytics } = await import("./analytics");
        const accounts = await import("./financial-accounts");
        const budgets = await import("./budgets");
        const clients = await import("./clients");
        const stewardship = await import("./stewardship-allocations");
        const { getTransactionStatement } = await import("./transaction-statement");
        const { statementCsv, statementHtml } = await import("@/lib/transaction-statement");
        const { getVatPosition } = await import("./vat");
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
          budgets: (await budgets.getWithSpending("w")).map(({ amount, spent }) => [amount, spent]),
          clients: await clients.listWithRollups("w"),
          reserves: (await stewardship.getReserveSummary("w")).map(({ reservedMinor }) => reservedMinor),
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
        const totalsBefore = await withBilledCostVat(client, totals);
        await client.query(`
          alter table transactions drop column vat_amount, drop column vat_settlement;
          alter table workspaces drop column vat_start_date, drop column vat_opening_balance;
        `);
        const [rowsBefore, storageBefore] = [await rows(), await storage()];
        assert.ok(totalsBefore.month.totalExpenses > 0 && totalsBefore.month.totalIncome > 0);
        assert.ok(Number(totalsBefore.budgets[0][1]) > 0 && totalsBefore.reserves[0] > 0 && totalsBefore.clients[0].fronted > 0);
        assert.equal("vat_amount" in rowsBefore[0], false);

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await totals(), totalsBefore);
        assert.deepEqual(
          await rows(),
          rowsBefore.map((row) => ({
            ...row, vat_amount: null, vat_settlement: false, project_id: null, project_cost_id: null,
            rebill_vat_mode: null, rebill_vat_rate_basis_points: null, is_refund: false,
          })),
        );
        assert.equal(await storage(), storageBefore, "the table is not rewritten");
        assert.deepEqual(
          (await client.query("select vat_start_date, vat_opening_balance from workspaces")).rows,
          [{ vat_start_date: null, vat_opening_balance: "0.00" }],
        );
        assert.equal(await getVatPosition("w"), null);
        const statement = await getTransactionStatement("w", june);
        assert.doesNotMatch(statementCsv(statement) + statementHtml(statement, june), /vat/i);
      } finally {
        await client.end();
      }
    });
  },
);
