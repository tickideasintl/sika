import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  accountTransfers,
  budgets,
  debtsCredits,
  financialAccounts,
  givingCommitments,
  goalActivities,
  goals,
  incomeAllocations,
  investments,
  invoicePayments,
  invoices,
  loansGiven,
  projectCosts,
  projectProducts,
  recurringMoneyAmountChanges,
  recurringMoneyOccurrences,
  recurringOutgoings,
  transactions,
  workspaces,
} from "@/db/schema";
import { VAT_KEEPS_POUNDS } from "@/lib/vat";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { currencySchema, homeCurrencySchema, idSchema, userIdSchema } from "./validation";

/** Carries a sentence written for the user. */
export class WorkspaceCurrencyError extends Error {}

/** Every table whose amounts are read in the workspace currency. */
export const MONEY_TABLES = [
  financialAccounts,
  transactions,
  accountTransfers,
  budgets,
  goals,
  goalActivities,
  givingCommitments,
  incomeAllocations,
  recurringOutgoings,
  recurringMoneyAmountChanges,
  recurringMoneyOccurrences,
  debtsCredits,
  loansGiven,
  investments,
  projectProducts,
  projectCosts,
  invoices,
  invoicePayments,
];

async function holdsMoneyRecords(workspaceId: string, executor: LedgerReader) {
  const checks = MONEY_TABLES.map(
    (table) => sql`exists (select 1 from ${table} where ${table.workspaceId} = ${workspaceId})`,
  );
  const [row] = await executor
    .select({ held: sql<boolean>`${sql.join(checks, sql` or `)}` })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.held ?? false;
}

/**
 * Lock the workspace row before reading or changing its currency. Every insert
 * that belongs to a workspace takes a key-share lock on that row, so a money
 * record being saved either commits before the check that follows or waits for
 * the new currency.
 */
export async function lockOwnedWorkspace(tx: LedgerTransaction, userId: string, workspaceId: string) {
  await lockWorkspaceLedger(tx, workspaceId);
  const [workspace] = await tx
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, userId)))
    .for("update");
  if (!workspace) throw new Error("Workspace not found or unauthorized");
  return workspace;
}

type LockedWorkspace = Awaited<ReturnType<typeof lockOwnedWorkspace>>;

function assertVatIsOff(workspace: LockedWorkspace) {
  if (workspace.vatStartDate) throw new WorkspaceCurrencyError(VAT_KEEPS_POUNDS);
}

/** Pass the workspace from `lockOwnedWorkspace`, in the same transaction. */
export async function assertCurrencyCanChange(tx: LedgerTransaction, workspace: LockedWorkspace, currency: string) {
  homeCurrencySchema.parse(currency);
  assertVatIsOff(workspace);
  if (await holdsMoneyRecords(workspace.id, tx)) {
    throw new WorkspaceCurrencyError(
      "This workspace already holds money records, so its currency is fixed. If the wrong currency was chosen, the owner can correct the label in Settings.",
    );
  }
}

async function getOwned(userId: string, workspaceId: string) {
  const [workspace] = await db
    .select({ currency: workspaces.currency })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, userId)));
  if (!workspace) throw new Error("Workspace not found or unauthorized");
  return workspace;
}

export async function getCurrencyStatus(userId: string, workspaceId: string) {
  userIdSchema.parse(userId);
  idSchema.parse(workspaceId);
  const { currency } = await getOwned(userId, workspaceId);
  const [locked, accounts, reserves, payments, prices] = await Promise.all([
    holdsMoneyRecords(workspaceId, db),
    db.selectDistinct({ currency: financialAccounts.currency }).from(financialAccounts)
      .where(and(eq(financialAccounts.workspaceId, workspaceId), ne(financialAccounts.currency, currency))),
    db.selectDistinct({ currency: incomeAllocations.currency }).from(incomeAllocations)
      .where(and(eq(incomeAllocations.workspaceId, workspaceId), ne(incomeAllocations.currency, currency))),
    db.selectDistinct({ currency: transactions.originalCurrency }).from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), isNotNull(transactions.originalCurrency))),
    db.selectDistinct({ currency: projectCosts.plannedCurrency }).from(projectCosts)
      .where(and(eq(projectCosts.workspaceId, workspaceId), isNotNull(projectCosts.plannedCurrency))),
  ]);
  return {
    currency,
    locked,
    /** Labels left behind when the currency could still be changed after use. */
    mismatched: [...new Set([...accounts, ...reserves].map((row) => row.currency))].sort(),
    /** Original currencies of payments and project prices, which cannot become the workspace currency. */
    usedInPayments: [...new Set([...payments, ...prices].map((row) => row.currency!))].sort(),
  };
}

/**
 * Replace a wrongly chosen currency everywhere it is stored. Only labels change:
 * no amount is converted. Choosing the current currency realigns accounts and
 * reserves that still carry another label.
 */
export async function correctCurrencyLabel(userId: string, workspaceId: string, input: { currency: string }) {
  userIdSchema.parse(userId);
  idSchema.parse(workspaceId);
  const currency = currencySchema.parse(input.currency);
  return db.transaction(async (tx) => {
    const workspace = await lockOwnedWorkspace(tx, userId, workspaceId);
    if (currency !== workspace.currency) {
      homeCurrencySchema.parse(currency);
      assertVatIsOff(workspace);
      const [payment] = await tx.select({ id: transactions.id }).from(transactions)
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.originalCurrency, currency)))
        .limit(1);
      if (payment) {
        throw new WorkspaceCurrencyError(
          `Some payments here were already sent or received in ${currency}, so the workspace cannot be in ${currency} too. Change those payments first.`,
        );
      }
      const [price] = await tx.select({ id: projectCosts.id }).from(projectCosts)
        .where(and(eq(projectCosts.workspaceId, workspaceId), eq(projectCosts.plannedCurrency, currency)))
        .limit(1);
      if (price) {
        throw new WorkspaceCurrencyError(
          `Some project prices here are in ${currency}, so the workspace cannot be in ${currency} too. Change those prices first.`,
        );
      }
    }
    const updatedAt = new Date();
    const [row] = await tx.update(workspaces).set({ currency, updatedAt })
      .where(eq(workspaces.id, workspaceId)).returning();
    await tx.update(financialAccounts).set({ currency, updatedAt })
      .where(and(eq(financialAccounts.workspaceId, workspaceId), ne(financialAccounts.currency, currency)));
    await tx.update(incomeAllocations).set({ currency })
      .where(and(eq(incomeAllocations.workspaceId, workspaceId), ne(incomeAllocations.currency, currency)));
    return row;
  });
}

/**
 * The currency an imported file must be in, checked against the one it was
 * reviewed in. Pass the ledger-locked transaction when saving the rows, so that
 * a correction cannot land between the check and the save.
 */
export async function getImportCurrency(
  workspaceId: string,
  accountId: string | null,
  reviewedCurrency?: string | null,
  executor: LedgerReader = db,
) {
  const [workspace] = await executor.select({ currency: workspaces.currency })
    .from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!workspace) throw new Error("Workspace not found");
  const { currency } = workspace;
  if (reviewedCurrency && reviewedCurrency !== currency) {
    throw new WorkspaceCurrencyError(
      `This workspace is now in ${currency}. Reload the page and review the file again.`,
    );
  }
  if (accountId) {
    const [account] = await executor.select({ name: financialAccounts.name, currency: financialAccounts.currency })
      .from(financialAccounts)
      .where(and(eq(financialAccounts.id, accountId), eq(financialAccounts.workspaceId, workspaceId)));
    if (account && account.currency !== currency) {
      throw new WorkspaceCurrencyError(
        `${account.name} is labelled ${account.currency} but this workspace is in ${currency}. The owner can correct the currency label in Settings, then import the file.`,
      );
    }
  }
  return currency;
}
