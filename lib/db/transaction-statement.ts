import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db/client";
import { financialAccounts, transactions, workspaces } from "@/db/schema";
import type { StatementRange, TransactionStatement } from "@/lib/transaction-statement";

export async function getTransactionStatement(
  workspaceId: string,
  { startDate, endDate }: StatementRange,
): Promise<TransactionStatement> {
  const rows = await db
    .select({
      workspaceName: workspaces.name,
      workspaceCurrency: workspaces.currency,
      vatStartDate: workspaces.vatStartDate,
      accountName: financialAccounts.name,
      transaction: {
        id: transactions.id,
        date: transactions.date,
        payee: transactions.payee,
        notes: transactions.notes,
        category: transactions.category,
        accountId: transactions.accountId,
        type: transactions.type,
        amount: transactions.amount,
        status: transactions.status,
        originalCurrency: transactions.originalCurrency,
        originalAmount: transactions.originalAmount,
        feeAmount: transactions.feeAmount,
        vatAmount: transactions.vatAmount,
        vatSettlement: transactions.vatSettlement,
        isRefund: transactions.isRefund,
      },
    })
    .from(workspaces)
    .leftJoin(transactions, and(
      eq(transactions.workspaceId, workspaces.id),
      gte(transactions.date, startDate),
      lte(transactions.date, endDate),
    ))
    .leftJoin(financialAccounts, and(
      eq(financialAccounts.id, transactions.accountId),
      eq(financialAccounts.workspaceId, workspaces.id),
    ))
    .where(eq(workspaces.id, workspaceId))
    .orderBy(asc(transactions.date), asc(transactions.id));

  const workspace = rows[0];
  if (!workspace) throw new Error("Workspace not found");

  return {
    workspaceName: workspace.workspaceName,
    currency: workspace.workspaceCurrency,
    ...(workspace.vatStartDate && { showVat: true }),
    transactions: rows.flatMap((row) => row.transaction ? [{
      ...row.transaction,
      accountId: row.accountName === null ? null : row.transaction.accountId,
      accountName: row.accountName,
      currency: workspace.workspaceCurrency,
    }] : []),
  };
}
