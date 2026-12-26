import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { withRefundMark } from "./borrowed-columns.fixture";
import { calculateAllocations } from "@/lib/stewardship-allocations";

// Upgrades a database of its own, holding income whose set-asides were worked out from
// the full payment. The services bind to DATABASE_URL on import, so they load after it
// points at that database.
const LAST_BEFORE = "0053_projects";
const UPGRADE = "0054_set_asides_without_vat";
const migrations = path.join(process.cwd(), "db/migrations");
const spring = { startDate: "2026-04-01", endDate: "2026-06-30" };

const PLANS = [
  { id: "last", from: "2026-01-01", basis: "net", rounding: null, rates: [["tithe", 1000], ["giving", 333], ["rest", 1267]] },
  { id: "first", from: "2026-05-01", basis: "net", rounding: "tithe", rates: [["tithe", 1111], ["giving", 777], ["rest", 8112]] },
  { id: "gross", from: "2026-06-01", basis: "gross", rounding: null, rates: [["tithe", 1000], ["rest", 2500]] },
] as const;

interface Income {
  id: string;
  workspace_id: string;
  amount: string;
  gross_income_amount: string | null;
  vat_amount: string | null;
  vat_settlement: boolean;
  status: string;
  date: string;
}

describe(
  "upgrading set-asides that counted VAT",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    const originalUrl = process.env.DATABASE_URL!;
    const databaseName = `sika_set_aside_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
    let admin: pg.Client;
    let client: pg.Client;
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

      client = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await client.connect();
      await migrate(drizzle(client), { migrationsFolder: folder });
    });

    after(async () => {
      await client?.end();
      await endPool?.();
      process.env.DATABASE_URL = originalUrl;
      await admin.query(`drop database if exists ${databaseName}`);
      await admin.end();
      await rm(folder, { recursive: true, force: true });
    });

    const planFor = (date: string) => PLANS.findLast(({ from }) => from <= date)!;
    const pence = (amount: string) => Math.round(Number(amount) * 100);
    /** What a payment sets aside in each bucket, on the full amount or without its VAT. */
    const setAside = (row: Income, withoutVat: boolean) => {
      const { id, basis, rounding, rates } = planFor(row.date);
      const income = withoutVat && row.vat_settlement ? 0
        : basis === "gross" ? pence(row.gross_income_amount!)
          : pence(row.amount) - (withoutVat ? pence(row.vat_amount ?? "0") : 0);
      return calculateAllocations(income, rates.map(([key, basisPoints]) => ({ key, basisPoints })), rounding)
        .amounts.map(({ key, amountMinor }) => [`${row.workspace_id}:${id}:${key}`, amountMinor] as const);
    };
    const entries = async () => (await client.query("select * from income_allocations order by id")).rows;

    it("takes the VAT out once, to the penny, and touches nothing else", async () => {
      await client.query(`
        insert into users (id, name, email) values ('u', 'Upgrade', 'upgrade@example.com');
        insert into workspaces (id, user_id, name, type, currency, is_default, vat_start_date) values
          ('vat', 'u', 'With VAT', 'business', 'GBP', true, '2026-04-01'),
          ('plain', 'u', 'Without VAT', 'business', 'GBP', false, null);
        insert into budgets (id, user_id, workspace_id, category, amount, period, start_date, end_date, type)
          values ('b', 'u', 'plain', 'Costs', 90000, 'quarterly', '2026-04-01', '2026-06-30', 'expense');
        insert into transactions (id, user_id, workspace_id, amount, gross_income_amount, date, type, category, status, vat_amount, vat_settlement)
          select w || n, 'u', w, (n * 7.13 + 0.01)::numeric(10, 2), (n * 9.17)::numeric(10, 2), date '2026-04-01' + (n % 91),
            'income', 'Sales', (array['cleared', 'reconciled', 'pending'])[1 + n % 3]::transaction_status,
            case when w = 'plain' then null when n % 11 = 0 then (n * 7.13 + 0.01)::numeric(10, 2) when n % 5 = 0 then null
              when n % 5 = 1 then 0 when n % 5 = 2 then 0.01 else round((n * 7.13 + 0.01)::numeric(10, 2) / 6, 2) end,
            w = 'vat' and n % 11 = 0 and n % 2 = 0
          from generate_series(1, 400) n, unnest(array['vat', 'plain']) w;
        insert into transactions (id, user_id, workspace_id, amount, date, type, category, status)
          values ('gift', 'u', 'vat', 20, '2026-06-30', 'giving', 'Tithe', 'cleared'),
                 ('cost', 'u', 'plain', 1234.56, '2026-05-05', 'expense', 'Costs', 'cleared');
      `);
      for (const w of ["vat", "plain"]) {
        for (const plan of PLANS) {
          await client.query(
            `insert into allocation_plan_versions (id, user_id, workspace_id, name, effective_date, income_basis, rounding_bucket_key)
              values ($1, 'u', $2, 'Plan', $3, $4, $5)`, [`${w}:${plan.id}`, w, plan.from, plan.basis, plan.rounding]);
          for (const [i, [key, rate]] of plan.rates.entries()) {
            await client.query(
              `insert into allocation_buckets (id, workspace_id, plan_version_id, key, name, basis_points, sort_order, is_tithe, is_giving_reserve)
                values ($1, $2, $3, $4, $4, $5, $6, $7, $7)`, [`${w}:${plan.id}:${key}`, w, `${w}:${plan.id}`, key, rate, i, key === "tithe"]);
          }
        }
      }
      const income: Income[] = (await client.query("select *, date::text as date from transactions where type = 'income' order by id")).rows;
      const cleared = income.filter(({ status }) => status !== "pending");
      const store = (row: Income, bucket: string, amount: number, type = "allocation", gift: string | null = null) => client.query(
        `insert into income_allocations (id, workspace_id, source_transaction_id, plan_version_id, bucket_id, entry_type, amount_minor,
            currency, basis_points_applied, linked_giving_transaction_id, effective_date)
          values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'GBP', 1, $7, $8)`,
        [row.workspace_id, row.id, bucket.slice(0, bucket.lastIndexOf(":")), bucket, type, amount, gift, row.date],
      );
      for (const [n, row] of cleared.entries()) {
        for (const [bucket, amount] of setAside(row, false)) {
          if (amount) await store(row, bucket, amount);
          // Some were set aside at another amount first, then corrected.
          if (n % 7 === 0) for (const change of [500, -500]) await store(row, bucket, change, "adjustment");
        }
      }
      // Income that has since been left out of the plan has nothing set aside, and must stay that way.
      const excluded = cleared.find((row) => row.workspace_id === "vat" && pence(row.vat_amount ?? "0") > 100 && row.date < "2026-05-01")!;
      for (const [bucket, amount] of setAside(excluded, false)) await store(excluded, bucket, -amount, "adjustment");
      const given = cleared.find((row) => row.workspace_id === "vat" && row.vat_settlement && row.date < "2026-05-01")!;
      await store(given, "vat:last:tithe", -2000, "fulfillment", "gift");

      const { db } = await import("@/db/client");
      endPool = () => db.$client.end();
      const { getAnalytics } = await import("./analytics");
      const { getWithSpending } = await import("./budgets");
      const { getReserveSummary } = await import("./stewardship-allocations");
      const ledger = await import("./transactions");
      const withoutVat = async () => ({
        report: await getAnalytics("plain", "custom", spring),
        budgets: await getWithSpending("plain"),
        reserves: await getReserveSummary("plain"),
      });
      const payments = async () => (await client.query("select * from transactions order by id")).rows;
      const [entriesBefore, paymentsBefore, plainBefore] = [await entries(), await payments(), await withRefundMark(client, withoutVat)];
      const full = (await client.query("select sum(amount) from transactions where workspace_id = 'plain' and type = 'income'")).rows[0].sum;
      assert.equal(plainBefore.report.totalIncome, Number(full));
      assert.equal(plainBefore.budgets[0].spent, 1234.56);

      await migrate(drizzle(client), { migrationsFolder: migrations });

      const sums = Object.fromEntries((await client.query(`
        select source_transaction_id || '/' || bucket_id as key, sum(amount_minor)::int as sum from income_allocations
        where entry_type <> 'fulfillment' group by 1 having sum(amount_minor) <> 0`)).rows.map(({ key, sum }) => [key, sum]));
      assert.deepEqual(sums, Object.fromEntries(cleared.filter((row) => row !== excluded).flatMap((row) =>
        setAside(row, true).filter(([, amount]) => amount !== 0).map(([bucket, amount]) => [`${row.id}/${bucket}`, amount]))));

      const now = await entries();
      const old = new Set(entriesBefore.map(({ id }) => id));
      assert.deepEqual(now.filter(({ id }) => old.has(id)), entriesBefore, "nothing recorded is rewritten, gifts included");
      const added = now.filter(({ id }) => !old.has(id));
      assert.ok(added.length > 100);
      const dates = new Map(income.map(({ id, date }) => [id, date]));
      for (const entry of added) {
        assert.deepEqual([entry.workspace_id, entry.entry_type, entry.note, entry.currency], ["vat", "adjustment", "VAT taken out", "GBP"]);
        const { rows: [{ date }] } = await client.query("select effective_date::text as date from income_allocations where id = $1", [entry.id]);
        assert.equal(date, dates.get(entry.source_transaction_id));
      }
      assert.deepEqual(
        await payments(),
        paymentsBefore.map((row) => ({ ...row, rebill_vat_mode: null, rebill_vat_rate_basis_points: null, is_refund: false })),
      );
      assert.deepEqual(await withoutVat(), plainBefore);

      await client.query(await readFile(path.join(migrations, `${UPGRADE}.sql`), "utf8"));
      assert.equal((await entries()).length, now.length, "a second run finds nothing to correct");
      const changed = cleared.find((row) => row.workspace_id === "vat" && row.status === "cleared" && pence(row.vat_amount ?? "0") > 100 &&
        !row.vat_settlement && row !== excluded)!;
      await ledger.update("vat", changed.id, { vatAmount: Number(changed.vat_amount), vatSettlement: false });
      assert.equal((await entries()).length, now.length, "the app agrees with what the upgrade worked out");
    });
  },
);
