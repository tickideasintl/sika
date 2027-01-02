import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { postgresConnection } from "@/scripts/backup-tools.mjs";

const V1_0_0_MIGRATIONS = 14;
const hasClientTools = spawnSync(process.env.PG_DUMP_BIN || "pg_dump", ["--version"]).status === 0;
const skip = !process.env.DATABASE_URL
  ? "requires DATABASE_URL"
  : !hasClientTools && !process.env.CI
    ? "requires the PostgreSQL client tools"
    : false;

describe("restoring a backup from an earlier release", { skip }, () => {
  const databases: string[] = [];
  let folder: string;
  let archive: string;

  function databaseUrl(name: string) {
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    return url.toString();
  }

  async function query(url: string, sql: string) {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(sql)).rows;
    } finally {
      await client.end();
    }
  }

  async function createDatabase(label: string) {
    const name = `sika_backup_test_${label}_${process.pid}`;
    await query(process.env.DATABASE_URL!, `CREATE DATABASE ${name}`);
    databases.push(name);
    return name;
  }

  async function migrateTo(name: string, count: number) {
    const migrationsFolder = join(folder, `migrations-${count}`);
    await cp("db/migrations", migrationsFolder, { recursive: true });
    const journalPath = join(migrationsFolder, "meta/_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    journal.entries = journal.entries.slice(0, count);
    await writeFile(journalPath, JSON.stringify(journal));
    const client = new Client({ connectionString: databaseUrl(name) });
    await client.connect();
    try {
      await migrate(drizzle(client), { migrationsFolder });
    } finally {
      await client.end();
    }
  }

  function dump(name: string, extraArgs: string[] = []) {
    const path = join(folder, `${name}.dump`);
    const result = spawnSync(
      process.env.PG_DUMP_BIN || "pg_dump",
      ["--format=custom", "--no-owner", "--no-privileges", "--file", path, ...extraArgs],
      { env: postgresConnection(databaseUrl(name)).env as NodeJS.ProcessEnv, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return path;
  }

  function restore(path: string, name: string) {
    const result = spawnSync(
      process.execPath,
      ["scripts/restore-backup.mjs", path, "--confirm", name],
      { env: { ...process.env, RESTORE_DATABASE_URL: databaseUrl(name) }, encoding: "utf8" },
    );
    return { status: result.status, output: result.stdout + result.stderr };
  }

  async function assertUntouched(name: string) {
    const tables = await query(
      databaseUrl(name),
      "SELECT 1 FROM pg_tables WHERE schemaname IN ('public', 'drizzle')",
    );
    assert.equal(tables.length, 0);
  }

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "sika-backup-test-"));
    const source = await createDatabase("source");
    await migrateTo(source, V1_0_0_MIGRATIONS);
    await query(databaseUrl(source), `
      INSERT INTO users (id, name, email) VALUES ('u', 'Ama', 'ama@example.test');
      INSERT INTO workspaces (id, user_id, name, type, is_default) VALUES ('w', 'u', 'Personal', 'personal', true);
      INSERT INTO transactions (id, user_id, workspace_id, amount, date, type, category)
        VALUES ('t', 'u', 'w', 12.34, '2026-08-01', 'expense', 'Groceries');
      INSERT INTO recurring_outgoings (id, user_id, workspace_id, name, amount, day_of_month)
        VALUES ('r', 'u', 'w', 'Rent', 500, 31);
      INSERT INTO outgoing_payment_logs (id, outgoing_id, user_id, amount, paid_at, period_month)
        VALUES ('p', 'r', 'u', 500, '2026-08-03', '2026-08-01');
    `);
    archive = dump(source);
  });

  after(async () => {
    for (const name of databases) {
      await query(process.env.DATABASE_URL!, `DROP DATABASE IF EXISTS ${name}`);
    }
    await rm(folder, { recursive: true, force: true });
  });

  it("loads a 1.0.0 backup and brings it up to the current schema", async () => {
    const target = await createDatabase("target");
    const result = restore(archive, target);
    assert.equal(result.status, 0, result.output);

    const rows = await query(
      databaseUrl(target),
      "SELECT amount, category FROM transactions ORDER BY amount",
    );
    assert.deepEqual(rows.map((row) => row.amount), ["12.34", "500.00"]);
    const journal = JSON.parse(await readFile("db/migrations/meta/_journal.json", "utf8"));
    const applied = await query(databaseUrl(target), "SELECT 1 FROM drizzle.__drizzle_migrations");
    assert.equal(applied.length, journal.entries.length);

    const again = restore(archive, target);
    assert.equal(again.status, 1);
    assert.match(again.output, /not empty/);
  });

  it("migrates a backup from a later release that is a few migrations behind", async () => {
    const source = await createDatabase("behind");
    await migrateTo(source, 47);
    const target = await createDatabase("behind_target");
    const result = restore(dump(source), target);
    assert.equal(result.status, 0, result.output);
  });

  it("keeps the VAT setting and the VAT on payments", async () => {
    const journal = JSON.parse(await readFile("db/migrations/meta/_journal.json", "utf8"));
    const source = await createDatabase("vat");
    await migrateTo(source, journal.entries.length);
    await query(databaseUrl(source), `
      INSERT INTO users (id, name, email) VALUES ('u', 'Ama', 'ama@example.test');
      INSERT INTO workspaces (id, user_id, name, type, is_default, vat_start_date, vat_opening_balance)
        VALUES ('w', 'u', 'Business', 'business', true, '2026-10-01', -12.50);
      INSERT INTO transactions (id, user_id, workspace_id, amount, date, type, category, vat_amount, vat_settlement)
        VALUES ('checked', 'u', 'w', 420, '2026-11-01', 'expense', 'Testing', 70, false),
               ('hmrc', 'u', 'w', 1240, '2026-11-05', 'expense', 'VAT', 1240, true),
               ('none', 'u', 'w', 34, '2026-11-06', 'expense', 'Labels', 0, false),
               ('unchecked', 'u', 'w', 5, '2026-11-07', 'expense', 'Labels', null, false);
    `);
    const target = await createDatabase("vat_target");
    const result = restore(dump(source), target);
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(
      await query(databaseUrl(target), "SELECT vat_start_date::text, vat_opening_balance FROM workspaces"),
      [{ vat_start_date: "2026-10-01", vat_opening_balance: "-12.50" }],
    );
    assert.deepEqual(
      await query(databaseUrl(target), "SELECT id, vat_amount, vat_settlement FROM transactions ORDER BY id"),
      [
        { id: "checked", vat_amount: "70.00", vat_settlement: false },
        { id: "hmrc", vat_amount: "1240.00", vat_settlement: true },
        { id: "none", vat_amount: "0.00", vat_settlement: false },
        { id: "unchecked", vat_amount: null, vat_settlement: false },
      ],
    );
  });

  it("keeps which payments are refunds, and marks none from before they could be", async () => {
    const journal = JSON.parse(await readFile("db/migrations/meta/_journal.json", "utf8"));
    const refunds = journal.entries.findIndex(({ tag }: { tag: string }) => tag === "0059_refunds");
    for (const [name, migrations, marked] of [["marked", journal.entries.length, true], ["unmarked", refunds, false]] as const) {
      const source = await createDatabase(`refunds_${name}`);
      await migrateTo(source, migrations);
      await query(databaseUrl(source), `
        INSERT INTO users (id, name, email) VALUES ('u', 'Ama', 'ama@example.test');
        INSERT INTO workspaces (id, user_id, name, type, is_default) VALUES ('w', 'u', 'Home', 'personal', true);
        INSERT INTO transactions (id, user_id, workspace_id, amount, date, type, category)
          VALUES ('back', 'u', 'w', 20, '2026-12-02', 'income', 'Shopping');
        ${marked ? "UPDATE transactions SET is_refund = true" : ""}
      `);
      const target = await createDatabase(`refunds_${name}_target`);
      const result = restore(dump(source), target);
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(await query(databaseUrl(target), "SELECT type, amount, is_refund FROM transactions"), [
        { type: "income", amount: "20.00", is_refund: marked },
      ]);
    }
  });

  it("defaults populated 0059 books to December on upgrade and restore, and keeps later choices", async () => {
    const journal = JSON.parse(await readFile("db/migrations/meta/_journal.json", "utf8"));
    const before = journal.entries.findIndex(({ tag }: { tag: string }) => tag === "0060_workspace_year_end");
    assert.equal(journal.entries[before - 1].tag, "0059_refunds");
    const source = await createDatabase("years");
    const url = databaseUrl(source);
    await migrateTo(source, before);
    await query(url, `
      INSERT INTO users (id, name, email) VALUES ('u', 'Ama', 'ama@example.test');
      INSERT INTO workspaces (id, user_id, name, type, is_default, vat_quarter_ends)
        VALUES ('a', 'u', 'Home', 'personal', true, null), ('b', 'u', 'Studio', 'business', false, 1);
      INSERT INTO transactions (id, user_id, workspace_id, amount, date, type, category)
        VALUES ('t', 'u', 'b', 45, '2028-02-29', 'expense', 'Supplies');
    `);
    const storage = () => query(url, "SELECT pg_relation_filenode('workspaces') AS node");
    const books = (name: string) => query(databaseUrl(name),
      "SELECT id, year_end_month, vat_quarter_ends FROM workspaces ORDER BY id");
    const expected = [
      { id: "a", year_end_month: 12, vat_quarter_ends: null },
      { id: "b", year_end_month: 12, vat_quarter_ends: 1 },
    ];
    const old = await createDatabase("old_years");
    const restored = restore(dump(source), old);
    assert.equal(restored.status, 0, restored.output);
    assert.deepEqual(await books(old), expected);

    const original = await storage();
    await migrateTo(source, journal.entries.length);
    assert.deepEqual(await storage(), original, "no table rewrite");
    assert.deepEqual(await books(source), expected);
    for (const invalid of ["0", "13", "null"]) {
      await assert.rejects(query(url, `UPDATE workspaces SET year_end_month = ${invalid}`), /constraint/);
    }
    await query(url, "UPDATE workspaces SET year_end_month = 2 WHERE id = 'b'");
    const current = await createDatabase("current_years");
    const result = restore(dump(source), current);
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(await books(current), [expected[0], { ...expected[1], year_end_month: 2 }]);
    for (const name of [source, old, current]) {
      assert.deepEqual(await query(databaseUrl(name), "SELECT workspace_id, amount, date::text FROM transactions"),
        [{ workspace_id: "b", amount: "45.00", date: "2028-02-29" }]);
    }
  });

  it("refuses a damaged backup without touching the target", async () => {
    const target = await createDatabase("damaged");
    const bytes = await readFile(archive);
    const truncated = join(folder, "truncated.dump");
    await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length * 0.9)));
    const text = join(folder, "text.dump");
    await writeFile(text, "not a backup");
    for (const path of [truncated, text]) {
      assert.equal(restore(path, target).status, 1);
      await assertUntouched(target);
    }
  });

  it("refuses a 1.0.0 backup that lost one of its own tables or its data", async () => {
    const source = await createDatabase("incomplete");
    await migrateTo(source, V1_0_0_MIGRATIONS);
    const target = await createDatabase("incomplete_target");
    const withoutData = restore(
      dump(source, ["--exclude-table-data=outgoing_payment_logs"]),
      target,
    );
    assert.equal(withoutData.status, 1);
    assert.match(withoutData.output, /without the data of these tables: outgoing_payment_logs/);

    await query(databaseUrl(source), "DROP TABLE transactions");
    const result = restore(dump(source), target);
    assert.equal(result.status, 1);
    assert.match(result.output, /missing required tables: transactions/);
    await assertUntouched(target);
  });

  it("refuses backups from other applications", async () => {
    const target = await createDatabase("foreign_target");
    const plain = await createDatabase("foreign");
    await query(databaseUrl(plain), "CREATE TABLE users (id text)");
    assert.match(restore(dump(plain), target).output, /missing the Drizzle migration journal/);

    const other = await createDatabase("foreign_drizzle");
    await query(databaseUrl(other), `
      CREATE SCHEMA drizzle;
      CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('x', 1700000000000);
    `);
    assert.match(restore(dump(other), target).output, /not made by this version of Sika/);
    await assertUntouched(target);
  });
});
