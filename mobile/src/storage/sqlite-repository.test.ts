import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openActiveWorkspace, rememberActiveWorkspace, selectLocalWorkspace } from "./active-workspace";
import { migrate } from "./migrations";
import { NodeSqliteExecutor } from "./node-sqlite-executor";
import { ExpoSecureKeyStore, MemorySecureKeyStore } from "./secure-store";
import { SqliteFinanceRepository } from "./sqlite-repository";

const day = "2026-03-10";

async function setup(t: TestContext) {
  const db = new NodeSqliteExecutor();
  t.after(() => db.close());
  await migrate(db);
  const repository = new SqliteFinanceRepository(db, () => new Date(2026, 2, 10, 12));
  const workspace = await repository.ensureDefaultWorkspace();
  return { db, repository, workspace };
}

test("runs idempotent migrations and bootstraps one workspace without signup or accounts", async (t) => {
  const { db, repository, workspace } = await setup(t);
  await Promise.all([migrate(db), migrate(db)]);
  assert.deepEqual((await db.getAll<{ version: number }>("SELECT version FROM schema_migrations")).map((row) => row.version), [1]);
  assert.equal(workspace.name, "Personal");
  assert.equal(workspace.currency, "GBP");
  assert.deepEqual(await Promise.all([repository.ensureDefaultWorkspace(), repository.ensureDefaultWorkspace()]), [workspace, workspace]);
  assert.deepEqual(await repository.getWorkspace(workspace.id), workspace);
  assert.deepEqual(await repository.listWorkspaces(), [workspace]);
  assert.equal(await repository.getWorkspace("missing"), null);
  assert.deepEqual(await repository.listAccounts(workspace.id), []);
  const summary = await repository.getOverviewSummary(workspace.id);
  assert.equal(summary.netPositionMinor, 0);
  assert.equal(summary.safeToSpendMinor, 0);
  assert.deepEqual(summary.recentTransactions, []);
  assert.equal(await repository.getActiveAllocationPlan(workspace.id), null);
  assert.deepEqual(await repository.getBucketReserveSummaries(workspace.id), []);
});

test("stores quick entry, reconciles asset/liability movement signs and omits pending from balances", async (t) => {
  const { repository: repo, workspace: { id } } = await setup(t);
  const cash = await repo.createAccount(id, { name: "Cash", accountClass: "asset", openingBalanceMinor: 10_000 });
  const card = await repo.createAccount(id, { name: "Card", accountClass: "liability", openingBalanceMinor: 2_000 });
  const deposit = await repo.createTransaction(id, { accountId: cash.id, type: "income", amountMinor: 20_000, date: day });
  const expense = await repo.createTransaction(id, { accountId: card.id, type: "expense", amountMinor: 500, date: day });
  await repo.createTransaction(id, { accountId: cash.id, type: "giving", amountMinor: 1_500, date: day });
  await repo.createTransaction(id, { accountId: cash.id, type: "expense", status: "pending", amountMinor: 999, date: day });
  assert.equal(deposit.status, "cleared");
  const funds = await repo.getOverviewSummary(id);
  assert.deepEqual([
    funds.assetsMinor, funds.liabilitiesMinor, funds.netPositionMinor, funds.incomeMinor, funds.expenseMinor, funds.givingMinor,
  ], [28_500, 2_500, 26_000, 20_000, 500, 1_500]);
  assert.equal(funds.recentTransactions.length, 4);
  assert.deepEqual((await repo.listAccounts(id)).map(({ name, balanceMinor }) => [name, balanceMinor]), [
    ["Card", 2_500], ["Cash", 28_500],
  ]);
  await repo.updateTransaction(id, expense.id, { ...expense, amountMinor: 700 });
  assert.equal((await repo.getOverviewSummary(id)).liabilitiesMinor, 2_700);
  await assert.rejects(repo.deleteAccount(id, card.id), /Remove or reassign/);
  await assert.rejects(repo.createTransaction(id, { ...deposit, accountId: "missing" }), /Account not found/);
  await assert.rejects(repo.createTransaction(id, { ...deposit, amountMinor: 1.25 }));
  await repo.deleteTransaction(id, expense.id);
  await repo.updateAccount(id, card.id, { ...card, name: "Credit card", openingBalanceMinor: 3_000 });
  assert.equal((await repo.getOverviewSummary(id)).liabilitiesMinor, 3_000);
  await repo.deleteAccount(id, card.id);
  assert.equal((await repo.listAccounts(id)).length, 1);
});

test("allocates eligible income, not pending income, transfers, reimbursements, or pre-plan income", async (t) => {
  const { repository: repo, workspace: { id } } = await setup(t);
  const account = await repo.createAccount(id, { name: "Cash", accountClass: "asset", openingBalanceMinor: 0 });
  const entry = { accountId: account.id, type: "income", amountMinor: 100_000, date: day } as const;
  await repo.createTransaction(id, { ...entry, date: "2026-03-09" });
  const plan = await repo.applyChristianStewardshipPreset(id);
  assert.equal((await repo.getActiveAllocationPlan(id))?.id, plan.id);
  const eligible = await repo.createTransaction(id, { ...entry, category: "Salary" });
  await repo.createTransaction(id, { ...entry, category: "Bank transfer" });
  await repo.createTransaction(id, { ...entry, tags: ["Reimbursement"] });
  const pending = await repo.createTransaction(id, { ...entry, status: "pending" });
  const snapshot = await repo.exportWorkspaceSnapshot(id);
  assert.equal(snapshot.incomeAllocations.length, 6);
  assert.ok(snapshot.incomeAllocations.every((row) => row.transactionId === eligible.id));
  assert.deepEqual((await repo.getBucketReserveSummaries(id)).map(({ bucket, reservedMinor }) => [bucket.key, reservedMinor]), [
    ["tithe", 10_000], ["giving", 5_000], ["savings", 15_000],
    ["utilities", 15_000], ["groceries", 15_000], ["expenses", 40_000],
  ]);
  await repo.updateTransaction(id, pending.id, { ...pending, status: "cleared" });
  assert.equal((await repo.getOverviewSummary(id)).givingReservesOwedMinor, 30_000);
  await assert.rejects(repo.saveAllocationPlan(id, { name: "Invalid", effectiveDate: day, buckets: [] }));
  assert.equal((await repo.getActiveAllocationPlan(id))?.id, plan.id);
});

test("fulfills reserves atomically and prevents an edit or dated gift from overdrawing them", async (t) => {
  const { repository: repo, workspace: { id } } = await setup(t);
  const account = await repo.createAccount(id, { name: "Cash", accountClass: "asset", openingBalanceMinor: 0 });
  const { buckets: [tithe, giving] } = await repo.applyChristianStewardshipPreset(id, "2026-03-01");
  const income = await repo.createTransaction(id, { accountId: account.id, type: "income", amountMinor: 10_000, date: day });
  const gift = { accountId: account.id, type: "giving", amountMinor: 300, date: day, fulfillBucketId: tithe.id } as const;
  await repo.createTransaction(id, gift);
  const existing = await repo.createTransaction(id, { ...gift, amountMinor: 100, fulfillBucketId: null });
  const linked = await repo.fulfillReserve(id, { bucketId: giving.id, transactionId: existing.id });
  assert.equal(linked.amountMinor, 100);
  await repo.fulfillReserve(id, { bucketId: giving.id, accountId: account.id, amountMinor: 50, date: day });
  const before = await repo.getOverviewSummary(id);
  assert.equal(before.givingReservesOwedMinor, 1_050);
  assert.equal(before.safeToSpendMinor, 8_500);
  await assert.rejects(repo.createTransaction(id, { ...gift, date: "2026-03-09" }), /exceeds the reserve/);
  await assert.rejects(repo.createTransaction(id, { ...gift, amountMinor: 701 }), /exceeds the reserve/);
  await assert.rejects(repo.fulfillReserve(id, { bucketId: giving.id, transactionId: existing.id }), /unlinked funds/);
  await assert.rejects(repo.updateTransaction(id, income.id, { ...income, amountMinor: 10 }), /exceeds the reserve/);
  await assert.rejects(repo.deleteTransaction(id, income.id), /exceeds the reserve/);
  assert.deepEqual(await repo.getOverviewSummary(id), before);
  await repo.deleteTransaction(id, existing.id);
  assert.equal((await repo.getOverviewSummary(id)).givingReservesOwedMinor, 1_150);
});

test("exports and restores all finance data, with rollback for an invalid reference", async (t) => {
  const { repository: source, workspace: { id } } = await setup(t);
  const { repository: target, workspace: other } = await setup(t);
  const account = await source.createAccount(id, { name: "Cash", accountClass: "asset", openingBalanceMinor: 1200 });
  const { buckets: [tithe] } = await source.applyChristianStewardshipPreset(id);
  await source.createTransaction(id, { accountId: account.id, type: "income", amountMinor: 6300, date: day, tags: ["Salary"] });
  await source.createTransaction(id, { accountId: account.id, type: "giving", amountMinor: 90, date: day, fulfillBucketId: tithe.id });
  const snapshot = await source.exportWorkspaceSnapshot(id);
  assert.deepEqual(await target.restoreWorkspaceSnapshot(snapshot), snapshot.workspace);
  assert.deepEqual(await target.exportWorkspaceSnapshot(id), snapshot);
  assert.deepEqual(await target.getOverviewSummary(id), await source.getOverviewSummary(id));
  assert.deepEqual(await target.getWorkspace(other.id), other);
  assert.deepEqual(await target.listWorkspaces(), [other, snapshot.workspace]);
  await target.restoreWorkspaceSnapshot(snapshot);
  const broken = { ...snapshot, transactions: [{ ...snapshot.transactions[0], accountId: "missing" }, snapshot.transactions[1]] };
  await assert.rejects(target.restoreWorkspaceSnapshot(broken), /FOREIGN KEY/);
  assert.deepEqual(await target.exportWorkspaceSnapshot(id), snapshot);
});

test("uses matching get/set/remove semantics for the native secure store and the test double", async () => {
  const memory = new MemorySecureKeyStore();
  const native = new ExpoSecureKeyStore({
    getItemAsync: (key) => memory.get(key), setItemAsync: (key, value) => memory.set(key, value),
    deleteItemAsync: (key) => memory.remove(key),
  });
  assert.equal(await native.get("workspace"), null);
  await native.set("workspace", "local-id");
  assert.equal(await native.get("workspace"), "local-id");
  await native.remove("workspace");
  assert.equal(await native.get("workspace"), null);
});

test("lists both local ledgers and persists switching after restoring a different workspace", async (t) => {
  const { repository: source, workspace: imported } = await setup(t);
  const { repository: target, workspace: original } = await setup(t);
  const store = new MemorySecureKeyStore();
  assert.deepEqual(await openActiveWorkspace(target, store), original);
  await target.createAccount(original.id, { name: "Original cash", accountClass: "asset", openingBalanceMinor: 1000 });
  await source.createAccount(imported.id, { name: "Imported cash", accountClass: "asset", openingBalanceMinor: 2000 });
  const restored = await target.restoreWorkspaceSnapshot(await source.exportWorkspaceSnapshot(imported.id));
  await rememberActiveWorkspace(store, restored);
  assert.deepEqual(await target.listWorkspaces(), [original, imported]);
  assert.deepEqual(await openActiveWorkspace(target, store), imported);

  for (const [id, balance] of [[original.id, 1000], [imported.id, 2000]] as const) {
    const selected = await selectLocalWorkspace(target, store, id);
    assert.equal((await target.getOverviewSummary(selected.id)).netPositionMinor, balance);
    assert.deepEqual(await openActiveWorkspace(target, store), selected);
  }
  await assert.rejects(selectLocalWorkspace(target, store, "missing"), /Workspace not found/);
  assert.deepEqual(await openActiveWorkspace(target, store), imported);
});
