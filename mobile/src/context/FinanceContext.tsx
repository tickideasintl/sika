import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AccountInput } from "@sika/core";
import { decryptBackupPayload, encryptBackupPayload } from "../backup/encrypted-backup";
import { rememberActiveWorkspace, selectLocalWorkspace } from "../storage/active-workspace";
import { initializeLocalFinance } from "../storage/local-finance";
import type { AllocationPlanInput, LocalFinanceRepository, LocalTransactionInput, ReserveFulfillmentInput } from "../storage/repository";
import type { LocalWorkspace } from "../storage/types";
import { enqueueForWorkspace } from "./workspace-actions";

async function readWorkspace(repository: LocalFinanceRepository, workspace: LocalWorkspace) {
  const id = workspace.id;
  const [workspaces, overview, accounts, transactions, activePlan, reserves] = await Promise.all([
    repository.listWorkspaces(),
    repository.getOverviewSummary(id),
    repository.listAccounts(id),
    repository.listTransactions(id),
    repository.getActiveAllocationPlan(id),
    repository.getBucketReserveSummaries(id),
  ]);
  return { workspace, workspaces, overview, accounts, transactions, activePlan, reserves };
}

type WorkspaceData = Awaited<ReturnType<typeof readWorkspace>>;
type Session = Awaited<ReturnType<typeof initializeLocalFinance>>;
type FinanceValue = {
  workspace: LocalWorkspace | null;
  workspaces: LocalWorkspace[];
  overview: WorkspaceData["overview"] | null;
  accounts: WorkspaceData["accounts"];
  transactions: WorkspaceData["transactions"];
  activePlan: WorkspaceData["activePlan"];
  reserves: WorkspaceData["reserves"];
  loading: boolean;
  error: string | null;
  addAccount(input: AccountInput): Promise<void>;
  addTransaction(input: LocalTransactionInput): Promise<void>;
  applyStewardshipPreset(): Promise<void>;
  savePlan(input: AllocationPlanInput): Promise<void>;
  fulfillReserve(input: ReserveFulfillmentInput): Promise<void>;
  getPlanForDate(date: string): Promise<WorkspaceData["activePlan"]>;
  exportEncryptedBackup(passphrase: string): Promise<string>;
  restoreEncryptedBackup(envelope: string, passphrase: string): Promise<void>;
  switchWorkspace(workspaceId: string): Promise<void>;
  refresh(): Promise<void>;
};

const FinanceContext = createContext<FinanceValue | null>(null);

export function FinanceProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<Session | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const perform = useCallback(<T,>(action: (current: Session) => Promise<T>): Promise<T> => {
    const result = queue.current.then(async () => {
      const current = session.current ??= await initializeLocalFinance();
      return action(current);
    });
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await perform(async ({ repository, workspace }) => setData(await readWorkspace(repository, workspace)));
    } catch {
      setError("Sika couldn’t open the local ledger. Try again.");
    } finally {
      setLoading(false);
    }
  }, [perform]);

  useEffect(() => { void refresh(); }, [refresh]);

  const activeWorkspaceId = data?.workspace.id;
  const actions = useMemo(() => {
    const update = (mutation: (current: Session) => Promise<unknown>) => perform(async (current) => {
      await mutation(current);
      setData(await readWorkspace(current.repository, current.workspace));
    });
    const scope = <T,>(action: (current: Session, workspaceId: string) => Promise<T>) =>
      enqueueForWorkspace(activeWorkspaceId, perform, action);
    const updateWorkspace = (mutation: (repository: LocalFinanceRepository, workspaceId: string) => Promise<unknown>) =>
      scope(async (current, workspaceId) => {
        await mutation(current.repository, workspaceId);
        setData(await readWorkspace(current.repository, current.workspace));
      });
    return {
      addAccount: (input: AccountInput) => updateWorkspace((repository, workspaceId) => repository.createAccount(workspaceId, input)),
      addTransaction: (input: LocalTransactionInput) => updateWorkspace((repository, workspaceId) => repository.createTransaction(workspaceId, input)),
      applyStewardshipPreset: () => updateWorkspace((repository, workspaceId) => repository.applyChristianStewardshipPreset(workspaceId)),
      savePlan: (input: AllocationPlanInput) => updateWorkspace((repository, workspaceId) => repository.saveAllocationPlan(workspaceId, input)),
      fulfillReserve: (input: ReserveFulfillmentInput) => updateWorkspace((repository, workspaceId) => repository.fulfillReserve(workspaceId, input)),
      getPlanForDate: (date: string) => scope(({ repository }, workspaceId) => repository.getActiveAllocationPlan(workspaceId, date)),
      exportEncryptedBackup: (passphrase: string) => scope(async ({ repository }, workspaceId) => (
        encryptBackupPayload(await repository.exportWorkspaceSnapshot(workspaceId), passphrase)
      )),
      restoreEncryptedBackup: (envelope: string, passphrase: string) => update(async (current) => {
        const snapshot = await decryptBackupPayload(envelope, passphrase);
        const restored = await current.repository.restoreWorkspaceSnapshot(snapshot);
        current.workspace = restored;
        await rememberActiveWorkspace(current.secureStore, restored);
      }),
      switchWorkspace: (workspaceId: string) => update(async (current) => {
        current.workspace = await selectLocalWorkspace(current.repository, current.secureStore, workspaceId);
      }),
      refresh,
    };
  }, [activeWorkspaceId, perform, refresh]);

  const value = useMemo<FinanceValue>(() => ({
    workspace: data?.workspace ?? null,
    workspaces: data?.workspaces ?? [],
    overview: data?.overview ?? null,
    accounts: data?.accounts ?? [],
    transactions: data?.transactions ?? [],
    activePlan: data?.activePlan ?? null,
    reserves: data?.reserves ?? [],
    loading,
    error,
    ...actions,
  }), [data, loading, error, actions]);

  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

export function useFinance() {
  const context = useContext(FinanceContext);
  if (!context) throw new Error("useFinance must be used inside FinanceProvider");
  return context;
}
