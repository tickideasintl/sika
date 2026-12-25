import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withBilledCostVat } from "./borrowed-columns.fixture";

// Upgrades a database of its own, so what each client owes can be read on both sides of
// the migration. The services bind to DATABASE_URL on import, so they load after it
// points there.
const migrations = path.resolve("db/migrations");
const LAST_BEFORE = "0055_invoices";

describe(
  "upgrading books that already bill costs to clients",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_billed_vat_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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
      await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, last + 1) }));
    });

    after(async () => {
      await endPool?.();
      process.env.DATABASE_URL = originalUrl;
      await admin.query(`drop database if exists ${databaseName}`);
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    });

    it("changes no stored row, client total or statement, with VAT on or off", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query("insert into users (id, name, email) values ('u', 'Upgrade', 'upgrade@example.com')");
        for (const [w, vatStart] of [["on", "2026-04-01"], ["off", null]]) {
          await client.query(`
            insert into workspaces (id, user_id, name, type, currency, vat_start_date)
              values ('${w}', 'u', '${w}', 'business', 'GBP', ${vatStart ? `'${vatStart}'` : "null"});
            insert into clients (id, user_id, workspace_id, name) select '${w}-c' || n, 'u', '${w}', 'Client ' || n from generate_series(1, 2) n;
            insert into recurring_outgoings (id, user_id, workspace_id, name, amount, type, day_of_month, client_id, rebill_mode, rebill_amount)
              values ('${w}-cost', 'u', '${w}', 'Hosting', 12.34, 'expense', 3, '${w}-c1', 'at_cost', null),
                     ('${w}-fixed', 'u', '${w}', 'Email', 10, 'expense', 4, '${w}-c1', 'fixed', 15),
                     ('${w}-kept', 'u', '${w}', 'Domain', 9, 'expense', 5, '${w}-c2', 'bundled', null);
            insert into recurring_money_drafts
                (id, user_id, workspace_id, recurring_money_id, name, period_month, due_date, expected_amount, type, client_id, rebill_mode, rebill_amount)
              select o.id || m, 'u', '${w}', o.id, o.name, make_date(2026, m, 1), make_date(2026, m, o.day_of_month), o.amount, 'expense',
                o.client_id, o.rebill_mode, o.rebill_amount
              from recurring_outgoings o, generate_series(3, 8) m where o.workspace_id = '${w}';
            insert into transactions (id, user_id, workspace_id, amount, date, type, category, client_id, vat_amount)
              select 'pay-' || d.id || part, 'u', '${w}', round(d.expected_amount / 2, 2), d.due_date + part, 'expense', 'Software', d.client_id,
                case when '${w}' = 'on' and part = 1 then 1.01 end
              from recurring_money_drafts d, generate_series(1, 2) part where d.workspace_id = '${w}' and d.period_month < '2026-08-01';
            insert into recurring_money_draft_settlements (id, user_id, workspace_id, draft_id, transaction_id, provenance)
              select 's-' || d.id || part, 'u', '${w}', d.id, 'pay-' || d.id || part, 'externally-created'
              from recurring_money_drafts d, generate_series(1, 2) part where d.workspace_id = '${w}' and d.period_month < '2026-08-01';
            insert into transactions (id, user_id, workspace_id, amount, date, type, category, client_id, vat_amount)
              select '${w}-t' || n, 'u', '${w}', n * 3.17, date '2026-03-01' + n * 4, (array['income', 'expense'])[1 + n % 2]::transaction_type,
                'Travel', '${w}-c' || 1 + n % 3 % 2, case when '${w}' = 'on' and n % 3 > 0 then n * 0.5 end
              from generate_series(1, 30) n;
          `);
        }

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const clients = await import("./clients");
        const figures = async () => {
          const read = [];
          for (const w of ["on", "off"]) {
            const rollups = await clients.listWithRollups(w);
            const statements = await Promise.all(rollups.flatMap(({ id }) => [
              clients.getStatementData(w, id),
              clients.getStatementData(w, id, { from: "2026-05-01", to: "2026-06-30" }),
            ]));
            read.push({ rollups, statements });
          }
          return read;
        };
        const tables = ["transactions", "recurring_outgoings", "recurring_money_drafts"];
        const eachTable = async (read: (table: string) => string) => {
          const found = [];
          for (const table of tables) found.push((await client.query(read(table))).rows);
          return found;
        };
        const rows = () => eachTable((table) => `select * from ${table} order by id`);
        const storage = () => eachTable((table) => `select pg_relation_filenode('${table}') as node`);

        const [figuresBefore, rowsBefore, storageBefore] = [
          await withBilledCostVat(client, figures), await rows(), await storage(),
        ];
        const asPaid = await client.query(`
          select sum(case when d.rebill_mode = 'at_cost' then t.amount when d.rebill_mode = 'fixed' and t.id like '%1' then 15 else 0 end)
            + (select sum(amount) from transactions where client_id = 'on-c1' and type = 'expense' and id like 'on-t%') as owed
          from recurring_money_draft_settlements s join recurring_money_drafts d on d.id = s.draft_id join transactions t on t.id = s.transaction_id
          where d.client_id = 'on-c1'`);
        assert.equal(figuresBefore[0].rollups[0].expectedRecovery, Number(asPaid.rows[0].owed), "what 1.2.0 says they owe");
        assert.equal("rebill_vat_mode" in rowsBefore[0][0], false);

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await figures(), figuresBefore);
        assert.deepEqual(
          await rows(),
          rowsBefore.map((table, index) => table.map((row) => ({
            ...row, rebill_vat_mode: null, rebill_vat_rate_basis_points: null, ...(tables[index] === "transactions" && { is_refund: false }),
          }))),
        );
        assert.deepEqual(await storage(), storageBefore, "no table is rewritten");
      } finally {
        await client.end();
      }
    });
  },
);
