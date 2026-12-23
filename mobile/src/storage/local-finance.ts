import { openDatabaseAsync } from "expo-sqlite";
import * as SecureStore from "expo-secure-store";
import { openActiveWorkspace } from "./active-workspace";
import { migrate } from "./migrations";
import { ExpoSecureKeyStore } from "./secure-store";
import { ExpoSqliteExecutor } from "./sqlite-adapter";
import { SqliteFinanceRepository } from "./sqlite-repository";

const secureStore = new ExpoSecureKeyStore(SecureStore);
let initialization: ReturnType<typeof openLocalFinance> | undefined;

async function openLocalFinance() {
  const executor = new ExpoSqliteExecutor(await openDatabaseAsync("sika.db"));
  await migrate(executor);
  const repository = new SqliteFinanceRepository(executor);
  const workspace = await openActiveWorkspace(repository, secureStore);
  return { repository, workspace, secureStore };
}

export function initializeLocalFinance() {
  return initialization ??= openLocalFinance().catch((error) => {
    initialization = undefined;
    throw error;
  });
}
