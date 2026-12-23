import { openDatabaseAsync } from "expo-sqlite";
import * as SecureStore from "expo-secure-store";
import { migrate } from "./migrations";
import { ExpoSecureKeyStore } from "./secure-store";
import { ExpoSqliteExecutor } from "./sqlite-adapter";
import { SqliteFinanceRepository } from "./sqlite-repository";
import type { LocalWorkspace } from "./types";

const activeWorkspaceKey = "sika.active-workspace";
const secureStore = new ExpoSecureKeyStore(SecureStore);
let initialization: ReturnType<typeof openLocalFinance> | undefined;

export async function rememberActiveWorkspace(workspace: LocalWorkspace) {
  await secureStore.set(activeWorkspaceKey, workspace.id).catch(() => undefined);
}

async function openLocalFinance() {
  const executor = new ExpoSqliteExecutor(await openDatabaseAsync("sika.db"));
  await migrate(executor);
  const repository = new SqliteFinanceRepository(executor);
  const activeId = await secureStore.get(activeWorkspaceKey).catch(() => null);
  const workspace = (activeId && await repository.getWorkspace(activeId)) || await repository.ensureDefaultWorkspace();
  if (workspace.id !== activeId) await rememberActiveWorkspace(workspace);
  return { repository, workspace };
}

export function initializeLocalFinance() {
  return initialization ??= openLocalFinance().catch((error) => {
    initialization = undefined;
    throw error;
  });
}
