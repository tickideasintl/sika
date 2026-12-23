import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AccountInput } from "@sika/core";
import { decryptBackupPayload, encryptBackupPayload } from "../backup/encrypted-backup";
import { initializeLocalFinance, rememberActiveWorkspace } from "../storage/local-finance";
import type { AllocationPlanInput, LocalFinanceRepository, LocalTransactionInput, ReserveFulfillmentInput } from "../storage/repository";
import type { LocalWorkspace } from "../storage/types";

async function readWorkspace(repository: LocalFinanceRepository, workspace: LocalWorkspace) {
  const id = workspace.id;
  const [overview, accounts, transactions, activePlan, reserves] = await Promise.all([
    repository.getOverviewSummary(id),
    repository.listAccounts(id),
    repository.listTransactions(id),
    repository.getActiveAllocationPlan(id),
    repository.getBucketReserveSummaries(id),
  ]);
  return { workspace, overview, accounts, transactions, activePlan, reserves };
}

type WorkspaceData = Awaited<ReturnType<typeof readWorkspace>>;
type Session = { repository: LocalFinanceRepository; workspace: LocalWorkspace };
type FinanceValue = {
  workspace: LocalWorkspace | null;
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

  const actions = useMemo(() => {
    const update = (mutation: (current: Session) => Promise<unknown>) => perform(async (current) => {
      await mutation(current);
      setData(await readWorkspace(current.repository, current.workspace));
    });
    return {
      addAccount: (input: AccountInput) => update(({ repository, workspace }) => repository.createAccount(workspace.id, input)),
      addTransaction: (input: LocalTransactionInput) => update(({ repository, workspace }) => repository.createTransaction(workspace.id, input)),
      applyStewardshipPreset: () => update(({ repository, workspace }) => repository.applyChristianStewardshipPreset(workspace.id)),
      savePlan: (input: AllocationPlanInput) => update(({ repository, workspace }) => repository.saveAllocationPlan(workspace.id, input)),
      fulfillReserve: (input: ReserveFulfillmentInput) => update(({ repository, workspace }) => repository.fulfillReserve(workspace.id, input)),
      getPlanForDate: (date: string) => perform(({ repository, workspace }) => repository.getActiveAllocationPlan(workspace.id, date)),
      exportEncryptedBackup: (passphrase: string) => perform(async ({ repository, workspace }) => (
        encryptBackupPayload(await repository.exportWorkspaceSnapshot(workspace.id), passphrase)
      )),
      restoreEncryptedBackup: (envelope: string, passphrase: string) => update(async (current) => {
        const snapshot = await decryptBackupPayload(envelope, passphrase);
        const restored = await current.repository.restoreWorkspaceSnapshot(snapshot);
        current.workspace = restored;
        await rememberActiveWorkspace(restored);
      }),
      refresh,
    };
  }, [perform, refresh]);

  const value = useMemo<FinanceValue>(() => ({
    workspace: data?.workspace ?? null,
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
