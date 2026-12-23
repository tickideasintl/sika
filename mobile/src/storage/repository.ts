import type {
  AccountInput,
  TransactionInput,
  allocationPlanInputSchema,
  reserveFulfillmentInputSchema,
} from "@sika/core";
import type { z } from "zod";
import type {
  BucketReserveSummary,
  LocalAccount,
  LocalAllocationBucket,
  LocalAllocationPlan,
  LocalReserveFulfillment,
  LocalTransaction,
  LocalWorkspace,
  OverviewSummary,
  WorkspaceBackupSnapshot,
} from "./types";

export type LocalTransactionInput = TransactionInput & {
  grossIncomeAmountMinor?: number | null;
  tags?: string[];
  fulfillBucketId?: string | null;
};

export type AllocationPlanInput = z.input<typeof allocationPlanInputSchema>;
export type ReserveFulfillmentInput = z.input<typeof reserveFulfillmentInputSchema>;
export type AllocationPlanWithBuckets = LocalAllocationPlan & { buckets: LocalAllocationBucket[] };
export type AccountWithBalance = LocalAccount & { balanceMinor: number };

export interface LocalFinanceRepository {
  ensureDefaultWorkspace(): Promise<LocalWorkspace>;
  listWorkspaces(): Promise<LocalWorkspace[]>;
  getWorkspace(workspaceId: string): Promise<LocalWorkspace | null>;
  listAccounts(workspaceId: string): Promise<AccountWithBalance[]>;
  createAccount(workspaceId: string, input: AccountInput): Promise<LocalAccount>;
  updateAccount(workspaceId: string, accountId: string, input: AccountInput): Promise<LocalAccount>;
  deleteAccount(workspaceId: string, accountId: string): Promise<void>;
  listTransactions(workspaceId: string): Promise<LocalTransaction[]>;
  createTransaction(workspaceId: string, input: LocalTransactionInput): Promise<LocalTransaction>;
  updateTransaction(workspaceId: string, transactionId: string, input: LocalTransactionInput): Promise<LocalTransaction>;
  deleteTransaction(workspaceId: string, transactionId: string): Promise<void>;
  applyChristianStewardshipPreset(workspaceId: string, effectiveDate?: string): Promise<AllocationPlanWithBuckets>;
  saveAllocationPlan(workspaceId: string, input: AllocationPlanInput): Promise<AllocationPlanWithBuckets>;
  getActiveAllocationPlan(workspaceId: string, asOf?: string): Promise<AllocationPlanWithBuckets | null>;
  getBucketReserveSummaries(workspaceId: string, asOf?: string): Promise<BucketReserveSummary[]>;
  fulfillReserve(workspaceId: string, input: ReserveFulfillmentInput): Promise<LocalReserveFulfillment>;
  getOverviewSummary(workspaceId: string): Promise<OverviewSummary>;
  exportWorkspaceSnapshot(workspaceId: string): Promise<WorkspaceBackupSnapshot>;
  restoreWorkspaceSnapshot(snapshot: WorkspaceBackupSnapshot): Promise<LocalWorkspace>;
}
