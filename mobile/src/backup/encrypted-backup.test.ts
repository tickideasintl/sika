import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "../storage/migrations";
import { NodeSqliteExecutor } from "../storage/node-sqlite-executor";
import { SqliteFinanceRepository } from "../storage/sqlite-repository";
import type { WorkspaceBackupSnapshot } from "../storage/types";
import { decryptBackupPayload, encryptBackupPayload } from "./encrypted-backup";

const passphrase = "  stewards protect their notebooks  ";
const empty: WorkspaceBackupSnapshot = {
  version: 1, workspace: { id: "workspace", name: "Personal", currency: "GBP", createdAt: "2026-03-10T12:00:00.000Z" },
  accounts: [], transactions: [], allocationPlans: [], allocationBuckets: [], incomeAllocations: [], reserveFulfillments: [],
};

test("round trips a versioned encrypted backup without emitting plaintext data", async () => {
  const envelope = await encryptBackupPayload(empty, passphrase);
  const parsed = JSON.parse(envelope);
  assert.equal(parsed.format, "sika-encrypted-backup");
  assert.equal(parsed.version, 1);
  assert.equal(parsed.cipher, "AES-256-GCM");
  assert.equal(envelope.includes(empty.workspace.name), false);
  assert.deepEqual(await decryptBackupPayload(envelope, passphrase), empty);
  const second = JSON.parse(await encryptBackupPayload(empty, passphrase));
  assert.notEqual(second.salt, parsed.salt);
  assert.notEqual(second.iv, parsed.iv);
});

test("rejects wrong and blank passphrases, tampering, invalid envelopes, and invalid snapshots", async () => {
  await assert.rejects(encryptBackupPayload(empty, " "), /Enter a backup passphrase/);
  await assert.rejects(encryptBackupPayload({ ...empty, accounts: [{} as never] }, passphrase));
  const envelope = await encryptBackupPayload(empty, passphrase);
  await assert.rejects(decryptBackupPayload(envelope, ""), /Enter a backup passphrase/);
  await assert.rejects(decryptBackupPayload(envelope, passphrase.trim()), /Could not unlock/);
  await assert.rejects(decryptBackupPayload("bad JSON", passphrase), /not a supported/);
  const original = JSON.parse(envelope);
  await assert.rejects(decryptBackupPayload(JSON.stringify({ ...original, iterations: 1 }), passphrase), /not a supported/);
  for (const key of ["ciphertext", "iv", "salt"] as const) {
    const value: string = original[key];
    const changed = (value[0] === "0" ? "1" : "0") + value.slice(1);
    await assert.rejects(decryptBackupPayload(JSON.stringify({ ...original, [key]: changed }), passphrase), /Could not unlock/);
  }
});

test("encrypts a SQLite export and restores equivalent data into a fresh SQLite database", async (t) => {
  const db = new NodeSqliteExecutor();
  const fresh = new NodeSqliteExecutor();
  t.after(() => { db.close(); fresh.close(); });
  await Promise.all([migrate(db), migrate(fresh)]);
  const now = () => new Date(2026, 2, 10, 12);
  const source = new SqliteFinanceRepository(db, now);
  const destination = new SqliteFinanceRepository(fresh, now);
  const { id } = await source.ensureDefaultWorkspace();
  const account = await source.createAccount(id, { name: "Dépôt", accountClass: "asset", openingBalanceMinor: 125 });
  const day = "2026-03-10";
  const { buckets: [tithe] } = await source.applyChristianStewardshipPreset(id, day);
  await source.createTransaction(id, { accountId: account.id, amountMinor: 2301, date: day, type: "income" });
  await source.createTransaction(id, { accountId: account.id, amountMinor: 90, date: day, type: "giving", fulfillBucketId: tithe.id });
  const snapshot = await source.exportWorkspaceSnapshot(id);
  const decrypted = await decryptBackupPayload(await encryptBackupPayload(snapshot, passphrase), passphrase);
  await destination.restoreWorkspaceSnapshot(decrypted);
  assert.deepEqual(await destination.exportWorkspaceSnapshot(id), snapshot);
  assert.deepEqual(await destination.getOverviewSummary(id), await source.getOverviewSummary(id));
});
