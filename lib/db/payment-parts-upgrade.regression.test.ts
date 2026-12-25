import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withRefundMark } from "./borrowed-columns.fixture";
import { BOOKS_FROM_1_3_0 } from "./payment-parts-upgrade.fixture";

// Upgrades a database of its own, so every figure can be read on both sides of the
// migration. The services bind to DATABASE_URL on import, so they load after it
// points there.
const migrations = path.resolve("db/migrations");
const LAST_BEFORE = "0057_credit_notes_off_client_totals";

describe(
  "upgrading books whose payments are already on invoices",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_payment_parts_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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

    it("moves no figure, and lists the payments that disagree with their invoice", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query(BOOKS_FROM_1_3_0);

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const clients = await import("./clients");
        const projects = await import("./projects");
        const invoices = await import("./invoices");
        const { getAnalytics } = await import("./analytics");
        const { getVatByQuarter } = await import("./vat-by-quarter");
        const figures = async () => ({
          projects: (await projects.list("w")).map((project) => ({
            ...project,
            // Who a payment follows is new. How much of it counts here is not.
            payments: project.payments.map(({ own_amount: _own, ...payment }) => payment),
          })),
          rollups: await clients.listWithRollups("w"),
          statements: await Promise.all(["juno", "elm"].map((id) => clients.getStatementData("w", id))),
          reports: await getAnalytics("w", "custom", { startDate: "2026-04-01", endDate: "2026-06-30" }),
          vat: await getVatByQuarter("w", "2026-07-01"),
        });

        // With no part placed, every payment counts whole where it is, as it did in 1.3.0.
        const columns = {
          has_place: "boolean not null default false", project_id: "text", project_cost_id: "text", client_id: "text",
          needs_check: "boolean not null default false",
        };
        for (const [name, type] of Object.entries(columns)) await client.query(`alter table invoice_payments add column ${name} ${type}`);
        const before = await withRefundMark(client, figures);
        for (const name of Object.keys(columns)) await client.query(`alter table invoice_payments drop column ${name}`);
        assert.deepEqual(before.rollups.map(({ name, received }) => [name, received]), [["Elm Studio", 0], ["Juno Cafe", 30]]);
        const payments = async () => (await client.query("select * from transactions order by id")).rows;
        const paymentsBefore = await payments();

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await figures(), before);
        assert.deepEqual(await payments(), paymentsBefore.map((row) => ({ ...row, is_refund: false })));
        const { rows } = await client.query(
          "select transaction_id, invoice_id, has_place, project_id, project_cost_id, client_id from invoice_payments where not needs_check order by 1, 2",
        );
        assert.deepEqual(rows.map((row) => Object.values(row)), [
          ["back", "n-menus", false, null, null, null],
          ["back-elm", "n-elm", true, null, null, "elm"],
          ["both", "i-menus", true, "menus", null, null],
          ["misfiled", "i-print", false, null, null, null],
          ["printer", "i-print", true, "menus", "print", null],
          ["tagged", "i-costs", true, null, null, "juno"],
          ["two", "i-extra", true, "menus", null, null],
          ["two", "i-more", true, "menus", null, null],
        ]);
        const checks = await invoices.listChecks("w");
        assert.deepEqual(
          checks.map((check) => [check.transaction_id, check.amount, check.counts_on.project_name, check.belongs_on.project_name ?? check.belongs_on.client_name]),
          [["moved", 100, "Shop signs", "Cafe menus"], ["untagged", 40, null, "Juno Cafe"], ["both", 200, "Cafe menus", "Juno Cafe"]],
        );

        await invoices.answerCheck("w", { invoiceId: "i-costs", transactionId: "both", move: true });
        const { received } = await clients.getWithRollup("w", "juno");
        assert.equal(received, 230);
        assert.equal((await projects.get("w", "menus")).payments.find(({ id }) => id === "both")!.amount, 1700);
        assert.deepEqual((await figures()).reports, before.reports);
        assert.deepEqual((await figures()).vat, before.vat);
      } finally {
        await client.end();
      }
    });
  },
);
