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
import { REFUNDS_FROM_1_4_0 } from "./refunds-upgrade.fixture";

// Upgrades a database of its own, so every figure can be read on both sides of the
// migration. The services bind to DATABASE_URL on import, so they load after it
// points there.
const migrations = path.resolve("db/migrations");
const LAST_BEFORE = "0058_payment_parts";

describe(
  "upgrading books that already hold refunds nobody has marked",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_refunds_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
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

    it("moves no figure and marks nothing", async () => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      try {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query(BOOKS_FROM_1_3_0 + REFUNDS_FROM_1_4_0);

        const { db } = await import("@/db/client");
        endPool = () => db.$client.end();
        const { getAnalytics } = await import("./analytics");
        const accounts = await import("./financial-accounts");
        const budgets = await import("./budgets");
        const clients = await import("./clients");
        const { getNetWorthSummary } = await import("./net-worth");
        const projects = await import("./projects");
        const { getReserveSummary } = await import("./stewardship-allocations");
        const { getTransactionStatement } = await import("./transaction-statement");
        const { statementCsv, statementHtml } = await import("@/lib/transaction-statement");
        const transactions = await import("./transactions");
        const { getVatPosition } = await import("./vat");
        const { getVatByQuarter } = await import("./vat-by-quarter");
        const may = { startDate: "2026-05-01", endDate: "2026-05-31" };
        const june = { startDate: "2026-06-01", endDate: "2026-06-30" };
        const figures = async () => {
          const range = { startDate: may.startDate, endDate: june.endDate };
          const statement = (await getTransactionStatement("w", range))!;
          return {
            reports: [await getAnalytics("w", "custom", may), await getAnalytics("w", "custom", june)],
            balances: (await accounts.list("w")).map(({ currentBalance }) => currentBalance),
            netWorth: await getNetWorthSummary("w"),
            budgets: await budgets.getWithSpending("w"),
            clients: await clients.listWithRollups("w"),
            clientStatements: await Promise.all(["juno", "elm"].map((id) => clients.getStatementData("w", id))),
            projects: (await projects.list("w")).map(projects.summarise),
            giving: await getReserveSummary("w"),
            vat: [await getVatPosition("w"), await getVatByQuarter("w", "2026-07-01")],
            statement: [statementCsv(statement), statementHtml(statement, range)],
            lists: await Promise.all((["income", "expense"] as const).map(async (type) => (
              (await transactions.list("w", { type })).map(({ id }) => id)
            ))),
          };
        };
        const payments = async () => (await client.query("select * from transactions order by id")).rows;
        const storage = async () => (await client.query("select pg_relation_filenode('transactions') as node")).rows[0].node;

        const [before, paymentsBefore, storageBefore] = [await withRefundMark(client, figures), await payments(), await storage()];
        assert.deepEqual(before.reports.map(({ totalIncome, totalExpenses }) => [totalIncome > 0, totalExpenses > 0]), [[true, true], [true, true]]);
        assert.equal(before.giving[0].reservedMinor, 7500);
        assert.equal("is_refund" in paymentsBefore[0], false);

        await migrate(drizzle(client), { migrationsFolder: migrations });

        assert.deepEqual(await figures(), before);
        assert.deepEqual(await payments(), paymentsBefore.map((row) => ({ ...row, is_refund: false })));
        assert.equal(await storage(), storageBefore, "the table is not rewritten");

        await transactions.update("w", "money-back", { isRefund: true, category: "Shopping" });
        const [mayAfter, juneAfter] = (await figures()).reports;
        assert.deepEqual(mayAfter, before.reports[0], "the month it was spent stays");
        assert.equal(juneAfter.totalIncome, Number((before.reports[1].totalIncome - 16.67).toFixed(2)));
        assert.equal(juneAfter.totalExpenses, Number((before.reports[1].totalExpenses - 16.67).toFixed(2)));
        await assert.rejects(
          client.query("update transactions set is_refund = true where id = 'gift'"), /chk_transactions_refund/,
        );
      } finally {
        await client.end();
      }
    });
  },
);
