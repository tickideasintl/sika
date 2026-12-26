import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withRefundMark } from "./borrowed-columns.fixture";

// Upgrades a database of its own, so what each client owes can be read on both sides of
// the migration. The services bind to DATABASE_URL on import, so they load after it
// points there.
const migrations = path.resolve("db/migrations");
const LAST_BEFORE = "0056_billed_cost_vat";

describe(
  "upgrading books that already hold invoices and credit notes",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_client_credits_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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

    it("changes no stored row, client total, statement or VAT, and guesses nothing", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query(`
          insert into users (id, name, email) values ('u', 'Upgrade', 'upgrade@example.com');
          insert into workspaces (id, user_id, name, type, currency, vat_start_date, vat_basis)
            values ('w', 'u', 'w', 'business', 'GBP', '2026-04-01', 'invoices');
          insert into clients (id, user_id, workspace_id, name) values ('c1', 'u', 'w', 'Brightwater Hotels'), ('c2', 'u', 'w', 'Harbour Cafe');
          insert into projects (id, user_id, workspace_id, name, client_id) values ('p', 'u', 'w', 'TV stick', 'c2');
          insert into transactions (id, user_id, workspace_id, amount, date, type, category, client_id, vat_amount, rebill_vat_mode, rebill_vat_rate_basis_points)
            values ('t1', 'u', 'w', 100, '2026-05-01', 'expense', 'Travel', 'c1', 0, 'plus', 2000),
                   ('t2', 'u', 'w', 50, '2026-05-02', 'expense', 'Travel', 'c1', 0, 'plus', 2000),
                   ('t3', 'u', 'w', 90, '2026-05-20', 'income', 'Sales', 'c1', 15, null, null),
                   ('t4', 'u', 'w', 10, '2026-06-03', 'expense', 'Refunds', 'c1', 1.67, 'plus', 2000),
                   ('t5', 'u', 'w', 30, '2026-06-04', 'expense', 'Travel', 'c2', null, null, null);
          insert into invoices (id, workspace_id, direction, project_id, client_id, party, number, issue_date, vat_date, amount, vat_amount, credits_invoice_id)
            values ('i1', 'w', 'sent', null, null, 'Brightwater Hotels', '1', '2026-05-10', '2026-05-10', 120, 20, null),
                   ('i2', 'w', 'sent', null, 'c1', 'Brightwater Hotels', '2', '2026-05-10', '2026-05-10', 60, 10, null),
                   ('i3', 'w', 'sent', 'p', null, 'Harbour Cafe', '3', '2026-05-10', '2026-05-10', 1200, 200, null),
                   ('i4', 'w', 'received', null, null, 'Rail Co', 'R1', '2026-05-10', '2026-05-10', 12, 2, null),
                   ('n1', 'w', 'sent', null, null, 'Brightwater Hotels', 'CN-1', '2026-06-01', '2026-06-01', 24, 4, 'i1'),
                   ('n2', 'w', 'sent', null, 'c1', 'Brightwater Hotels', 'CN-2', '2026-06-01', '2026-06-01', 12, 2, 'i2'),
                   ('n3', 'w', 'sent', 'p', null, 'Harbour Cafe', 'CN-3', '2026-06-01', '2026-06-01', 120, 20, 'i3'),
                   ('n4', 'w', 'received', null, null, 'Rail Co', 'RC-1', '2026-06-01', '2026-06-01', 6, 1, 'i4');
          insert into invoice_payments (invoice_id, transaction_id, workspace_id, amount)
            values ('i1', 't3', 'w', 60), ('i2', 't3', 'w', 30), ('n1', 't4', 'w', 10);
        `);

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const clients = await import("./clients");
        const invoices = await import("./invoices");
        const { getVatByQuarter } = await import("./vat-by-quarter");
        const figures = async () => ({
          rollups: await clients.listWithRollups("w"),
          statements: await Promise.all(["c1", "c2"].flatMap((id) => [
            clients.getStatementData("w", id),
            clients.getStatementData("w", id, { from: "2026-06-01", to: "2026-06-30" }),
          ])),
          vat: await getVatByQuarter("w", "2026-07-01"),
        });
        const tables = ["invoices", "invoice_payments", "transactions", "clients", "projects"];
        const eachTable = async (read: (table: string) => string) => {
          const found = [];
          for (const table of tables) found.push((await client.query(read(table))).rows);
          return found;
        };
        const rows = () => eachTable((table) => `select * from ${table} order by 1, 2`);
        const storage = () => eachTable((table) => `select pg_relation_filenode('${table}') as node`);

        const [rowsBefore, storageBefore] = [await rows(), await storage()];
        const later = {
          has_place: "boolean not null default false", project_id: "text", project_cost_id: "text", client_id: "text",
          needs_check: "boolean not null default false",
        };
        await client.query("alter table invoices add column billed_costs_amount numeric");
        for (const [name, type] of Object.entries(later)) await client.query(`alter table invoice_payments add column ${name} ${type}`);
        const figuresBefore = await withRefundMark(client, figures);
        await client.query("alter table invoices drop column billed_costs_amount");
        for (const name of Object.keys(later)) await client.query(`alter table invoice_payments drop column ${name}`);
        assert.deepEqual(figuresBefore.rollups.map(({ notYetRecovered }) => notYetRecovered), [90, 30], "what main says they owe");

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await figures(), figuresBefore);
        const [invoicesBefore, matchesBefore, ...othersBefore] = rowsBefore;
        const nowhere = { has_place: false, project_id: null, project_cost_id: null, client_id: null, needs_check: false };
        assert.deepEqual(await rows(), [
          invoicesBefore.map((row) => ({ ...row, billed_costs_amount: null })),
          // Migration 0058 then says which client a part is for, where the payment says the same.
          matchesBefore.map((row) => ({ ...row, ...nowhere, ...(row.invoice_id === "i2" && { has_place: true, client_id: "c1" }) })),
          othersBefore[0].map((row) => ({ ...row, is_refund: false })),
          ...othersBefore.slice(1),
        ]);
        assert.deepEqual(await storage(), storageBefore, "no table is rewritten");

        const first = { party: "Brightwater Hotels", number: "1", issueDate: "2026-05-10", amount: 120, vatAmount: 20 };
        await invoices.update("w", "i1", { ...first, clientId: "c1" });
        await invoices.update("w", "n1", { ...first, number: "CN-1", issueDate: "2026-06-01", amount: 24, vatAmount: 4, billedCostsAmount: 24 });
        const [owed] = await clients.listWithRollups("w");
        assert.deepEqual([owed.credited, owed.refunded, owed.notYetRecovered], [24, 10, 76], "an old credit note works once linked");
        assert.deepEqual((await getVatByQuarter("w", "2026-07-01"))!.owed, figuresBefore.vat!.owed);
      } finally {
        await client.end();
      }
    });
  },
);
