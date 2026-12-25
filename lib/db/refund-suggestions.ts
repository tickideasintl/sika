import { and, desc, eq, gte, isNotNull, lte, ne, or } from "drizzle-orm";
import { fromMinorUnits } from "@sika/core/money";
import { db } from "@/db/client";
import { incomeAllocations, invoicePayments, invoices, recurringMoneySettlements, transactions, workspaces } from "@/db/schema";
import { invoiceList } from "@/lib/invoices";
import { type RefundCandidate, refundWindowStart, type RefundSuggestion, suggestRefund } from "@/lib/refund-suggestions";
import { idSchema, refundCandidateSchema, workspaceIdSchema } from "./validation";

/** What each payment may be a refund of, in the order given. */
export async function suggestRefunds(workspaceId: string, payments: readonly RefundCandidate[]): Promise<(RefundSuggestion | null)[]> {
  workspaceIdSchema.parse(workspaceId);
  if (payments.length === 0) return [];
  const dates = payments.map(({ date }) => date).sort();
  const [[workspace], rows] = await Promise.all([
    db.select({ currency: workspaces.currency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
    db
      .select({
        type: transactions.type, payee: transactions.payee, notes: transactions.notes, amount: transactions.amount,
        date: transactions.date, category: transactions.category,
      })
      .from(transactions)
      .where(and(
        eq(transactions.workspaceId, workspaceId),
        ne(transactions.type, "giving"),
        eq(transactions.isRefund, false),
        eq(transactions.vatSettlement, false),
        or(isNotNull(transactions.payee), isNotNull(transactions.notes)),
        gte(transactions.date, refundWindowStart(dates[0])),
        lte(transactions.date, dates.at(-1)!),
      )),
  ]);
  if (!workspace) throw new Error("Workspace not found");
  const earlier = rows.map((row) => ({ ...row, amount: Number(row.amount) }));
  return payments.map((payment) => suggestRefund(payment, earlier, workspace.currency));
}

/** The credit notes a payment is on say it is a refund, and what they reduce says of what. */
async function creditNoteRefund(workspaceId: string, transactionId: string): Promise<RefundSuggestion | "invoice" | null> {
  const matched = await db
    .select({ number: invoices.number, credits_invoice_id: invoices.creditsInvoiceId })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .where(and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.transactionId, transactionId)));
  if (matched.length === 0) return null;
  if (matched.some((row) => row.credits_invoice_id === null)) return "invoice";
  const [paid] = await db
    .select({ category: transactions.category })
    .from(invoicePayments)
    .innerJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
    .where(and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.invoiceId, matched[0].credits_invoice_id!)))
    .orderBy(desc(transactions.date), desc(transactions.id))
    .limit(1);
  return { category: paid?.category ?? null, reason: `It is on ${invoiceList(matched)}.` };
}

/** What one payment may be a refund of, and what giving set aside from it, in pounds or whatever the workspace uses. */
export async function describeRefund(workspaceId: string, input: unknown): Promise<{ suggestion: RefundSuggestion | null; setAside: number }> {
  workspaceIdSchema.parse(workspaceId);
  const { id, ...payment } = refundCandidateSchema.parse(input);
  const [byName] = await suggestRefunds(workspaceId, [payment]);
  if (!id) return { suggestion: byName, setAside: 0 };
  idSchema.parse(id);
  const [credit, settles, entries] = await Promise.all([
    creditNoteRefund(workspaceId, id),
    db.$count(recurringMoneySettlements, and(
      eq(recurringMoneySettlements.workspaceId, workspaceId), eq(recurringMoneySettlements.transactionId, id),
    )),
    db
      .select({ amount: incomeAllocations.amountMinor })
      .from(incomeAllocations)
      .where(and(
        eq(incomeAllocations.workspaceId, workspaceId),
        eq(incomeAllocations.sourceTransactionId, id),
        ne(incomeAllocations.entryType, "fulfillment"),
      )),
  ]);
  return {
    // Neither can be marked, so there is nothing to suggest.
    suggestion: credit === "invoice" || settles > 0 ? null
      : credit ? { ...credit, category: credit.category ?? byName?.category ?? null } : byName,
    setAside: fromMinorUnits(entries.reduce((sum, { amount }) => sum + amount, 0)),
  };
}
