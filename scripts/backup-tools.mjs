/* global process, URL */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { devNull } from "node:os";

const migrationsMeta = new URL("../db/migrations/meta/", import.meta.url);
const readMeta = (file) => JSON.parse(readFileSync(new URL(file, migrationsMeta), "utf8"));
const migrations = readMeta("_journal.json").entries;

function tablesAfterMigration(index) {
  for (let current = index; current >= 0; current -= 1) {
    const snapshot = `${String(current).padStart(4, "0")}_snapshot.json`;
    if (existsSync(new URL(snapshot, migrationsMeta))) {
      return Object.values(readMeta(snapshot).tables).map((table) => table.name);
    }
  }
  throw new Error(`No schema snapshot covers migration ${index}`);
}

export const REQUIRED_BACKUP_TABLES = tablesAfterMigration(migrations.length - 1);

export function requiredTablesForJournal(journalSql) {
  const rows = journalSql.match(/^COPY [^\n]*__drizzle_migrations [^\n]*\n([\s\S]*?)^\\\.$/m)?.[1] ?? "";
  const applied = rows.split("\n").filter(Boolean).map((row) => Number(row.split("\t")[2]));
  if (applied.length === 0) {
    throw new Error("Backup has no applied migrations, so it is not a complete Sika backup");
  }
  const newest = Math.max(...applied);
  const index = migrations.findIndex((migration) => migration.when === newest);
  if (index < 0) {
    throw new Error(
      "Backup was not made by this version of Sika or an earlier one. If it came from a newer version, use that version's commands.",
    );
  }
  return tablesAfterMigration(index);
}

function decodeUrlPart(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function postgresConnection(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("Database URL is invalid");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("Database URL must use postgres:// or postgresql://");
  }

  const databaseName = decodeUrlPart(parsed.pathname.replace(/^\//, ""));
  if (!parsed.hostname || !databaseName) {
    throw new Error("Database URL must include a host and database name");
  }

  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGUSER: decodeUrlPart(parsed.username),
    PGPASSWORD: decodeUrlPart(parsed.password),
    PGDATABASE: databaseName,
  };
  const queryEnvironment = {
    sslmode: "PGSSLMODE",
    sslcert: "PGSSLCERT",
    sslkey: "PGSSLKEY",
    sslrootcert: "PGSSLROOTCERT",
    application_name: "PGAPPNAME",
    options: "PGOPTIONS",
  };
  for (const [queryName, environmentName] of Object.entries(queryEnvironment)) {
    const value = parsed.searchParams.get(queryName);
    if (value) env[environmentName] = value;
  }

  return { databaseName, env };
}

function tablesWithoutEntry(toc, entry, tables) {
  return tables.filter((table) => {
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`\\b${entry}\\s+public\\s+${escaped}\\b`).test(toc);
  });
}

export function assertArchiveToc(toc, requiredTables = REQUIRED_BACKUP_TABLES) {
  const missing = tablesWithoutEntry(toc, "TABLE", requiredTables);
  if (missing.length > 0) {
    throw new Error(`Backup is missing required tables: ${missing.join(", ")}`);
  }
  if (!/\bTABLE\s+(?:drizzle|public)\s+__drizzle_migrations\b/.test(toc)) {
    throw new Error("Backup is missing the Drizzle migration journal");
  }
}

export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: options.env ?? process.env,
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let stdout = "";
    let stderr = "";
    if (options.capture) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
    }
    child.on("error", (error) => {
      reject(
        error.code === "ENOENT"
          ? new Error(`${command} was not found. Install the PostgreSQL 16 client tools.`)
          : error,
      );
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
      }
    });
  });
}

export async function validateBackupArchive(archivePath) {
  const archive = await stat(archivePath).catch(() => null);
  if (!archive?.isFile() || archive.size === 0) {
    throw new Error(`Backup archive is missing or empty: ${archivePath}`);
  }

  const pgRestore = process.env.PG_RESTORE_BIN || "pg_restore";
  const { stdout: toc } = await runCommand(pgRestore, ["--list", archivePath], {
    capture: true,
  });
  assertArchiveToc(toc, []);
  const { stdout: journal } = await runCommand(
    pgRestore,
    ["--data-only", "--table=__drizzle_migrations", "--file=-", archivePath],
    { capture: true },
  );
  const requiredTables = requiredTablesForJournal(journal);
  assertArchiveToc(toc, requiredTables);
  const withoutData = tablesWithoutEntry(toc, "TABLE DATA", requiredTables);
  if (withoutData.length > 0) {
    throw new Error(`Backup was made without the data of these tables: ${withoutData.join(", ")}`);
  }
  await runCommand(pgRestore, ["--file", devNull, archivePath]);
  return { sizeBytes: archive.size };
}

export function positionalArgument(args, flagNames = []) {
  return args.find((argument, index) => {
    if (argument.startsWith("-")) return false;
    return index === 0 || !flagNames.includes(args[index - 1]);
  });
}

export function flagValue(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("-")) throw new Error(`${name} requires a value`);
  return value;
}
