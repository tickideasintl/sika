import type {
  AccountClass,
  TransactionStatus,
  TransactionType,
  allocationPlanInputSchema,
  bucketInputSchema,
} from "@sika/core";
import type { z } from "zod";

export interface LocalWorkspace {
  id: string;
  name: string;
  currency: string;
  createdAt: string;
}

export interface LocalAccount {
  id: string;
  workspaceId: string;
  name: string;
  accountClass: AccountClass;
  openingBalanceMinor: number;
  createdAt: string;
}

export interface LocalTransaction {
  id: string;
  workspaceId: string;
  accountId: string;
  type: TransactionType;
  status: TransactionStatus;
  amountMinor: number;
  grossIncomeAmountMinor: number | null;
  date: string;
  category: string | null;
  notes: string | null;
  tags: string[];
  createdAt: string;
}

export interface LocalAllocationPlan extends Omit<z.output<typeof allocationPlanInputSchema>, "buckets"> {
  id: string;
  workspaceId: string;
  createdAt: string;
}

export interface LocalAllocationBucket extends z.output<typeof bucketInputSchema> {
  id: string;
  workspaceId: string;
  planId: string;
  sortOrder: number;
}

export interface LocalIncomeAllocation {
  workspaceId: string;
  transactionId: string;
  bucketId: string;
  amountMinor: number;
}

export interface LocalReserveFulfillment {
  id: string;
  workspaceId: string;
  transactionId: string;
  bucketId: string;
  amountMinor: number;
  note: string | null;
}

export interface BucketReserveSummary {
  bucket: LocalAllocationBucket;
  reservedMinor: number;
  fulfilledMinor: number;
  remainingReserveMinor: number;
}

export interface OverviewSummary {
  workspace: LocalWorkspace;
  assetsMinor: number;
  liabilitiesMinor: number;
  netPositionMinor: number;
  incomeMinor: number;
  expenseMinor: number;
  givingMinor: number;
  givingReservesOwedMinor: number;
  safeToSpendMinor: number;
  recentTransactions: LocalTransaction[];
}

export interface WorkspaceBackupSnapshot {
  version: 1;
  workspace: LocalWorkspace;
  accounts: LocalAccount[];
  transactions: LocalTransaction[];
  allocationPlans: LocalAllocationPlan[];
  allocationBuckets: LocalAllocationBucket[];
  incomeAllocations: LocalIncomeAllocation[];
  reserveFulfillments: LocalReserveFulfillment[];
}
