import assert from "node:assert/strict";
import { test } from "node:test";
import { migrate } from "../storage/migrations";
import { NodeSqliteExecutor } from "../storage/node-sqlite-executor";
import { SqliteFinanceRepository } from "../storage/sqlite-repository";
import { enqueueForWorkspace } from "./workspace-actions";

test("a queued account save retains the displayed workspace when a restore finishes first", async (t) => {
  const sourceDb = new NodeSqliteExecutor();
  const targetDb = new NodeSqliteExecutor();
  t.after(() => { sourceDb.close(); targetDb.close(); });
  await Promise.all([migrate(sourceDb), migrate(targetDb)]);
  const source = new SqliteFinanceRepository(sourceDb);
  const target = new SqliteFinanceRepository(targetDb);
  const original = await target.ensureDefaultWorkspace();
  const imported = await source.ensureDefaultWorkspace();
  const snapshot = await source.exportWorkspaceSnapshot(imported.id);
  type Session = { workspaceId: string };
  const session: Session = { workspaceId: original.id };
  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(action: (current: Session) => Promise<T>) {
    const result = tail.then(() => action(session));
    tail = result.catch(() => undefined);
    return result;
  }

  const restore = enqueue(async (current) => {
    current.workspaceId = (await target.restoreWorkspaceSnapshot(snapshot)).id;
  });
  const save = (displayedId?: string) => enqueueForWorkspace<Session, void>(displayedId, enqueue, async (current, workspaceId) => {
    assert.equal(current.workspaceId, imported.id);
    await target.createAccount(workspaceId, { name: "Cash", accountClass: "asset", openingBalanceMinor: 500 });
  });
  const originalSave = save(session.workspaceId);
  await Promise.all([restore, originalSave]);
  assert.equal((await target.getOverviewSummary(original.id)).netPositionMinor, 500);
  assert.deepEqual(await target.listAccounts(imported.id), []);
  await assert.rejects(save(), /Open a local workspace first/);
});
