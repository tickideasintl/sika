import type { LocalFinanceRepository } from "./repository";
import type { SecureKeyStore } from "./secure-store";
import type { LocalWorkspace } from "./types";

const activeWorkspaceKey = "sika.active-workspace";

export function rememberActiveWorkspace(store: SecureKeyStore, workspace: LocalWorkspace) {
  return store.set(activeWorkspaceKey, workspace.id).catch(() => undefined);
}

export async function openActiveWorkspace(repository: LocalFinanceRepository, store: SecureKeyStore) {
  const activeId = await store.get(activeWorkspaceKey).catch(() => null);
  const workspace = (activeId && await repository.getWorkspace(activeId)) || await repository.ensureDefaultWorkspace();
  if (workspace.id !== activeId) await rememberActiveWorkspace(store, workspace);
  return workspace;
}

export async function selectLocalWorkspace(repository: LocalFinanceRepository, store: SecureKeyStore, workspaceId: string) {
  const workspace = await repository.getWorkspace(workspaceId);
  if (!workspace) throw new Error("Workspace not found on this device.");
  await rememberActiveWorkspace(store, workspace);
  return workspace;
}
