import { sql } from "drizzle-orm";
import { transactions } from "@/db/schema";
import type { TransactionType } from "@/types";

/** The rule in @sika/core/refunds, for adding up in the database. */

/** Carries a sentence written for the user. */
export class RefundError extends Error {}

/** Whether a payment counts as income, spending or giving. */
export const countsAsType = sql<TransactionType>`(case
  when ${transactions.isRefund} and ${transactions.type} = 'income' then 'expense'
  when ${transactions.isRefund} and ${transactions.type} = 'expense' then 'income'
  else ${transactions.type} end)`;

const sign = sql`(case when ${transactions.isRefund} then -1 else 1 end)`;

/**
 * What a payment adds to that total wherever money is reported, budgeted or safe to spend:
 * `splitPayment`'s net amount, below zero for a refund. Balances, matching and what is
 * still to pay use the full amount, because they follow the bank.
 */
export const countedAmount = sql`(${sign} * (${transactions.amount} - coalesce(${transactions.vatAmount}, 0)))`;

/** The VAT it adds to sales or to costs, by the same rule. */
export const countedVat = sql`(${sign} * ${transactions.vatAmount})`;

interface RefundPayment {
  type: TransactionType;
  vatSettlement: boolean;
}

/** The mark to store for a payment. One kept from before goes when the money turns out to have moved the other way. */
export function resolveRefund(
  payment: RefundPayment,
  asked: boolean | undefined,
  stored?: { type: TransactionType; isRefund: boolean },
): boolean {
  const isRefund = asked ?? (stored?.type === payment.type && stored.isRefund);
  if (!isRefund) return false;
  if (payment.type === "giving") throw new RefundError("Giving cannot be marked as a refund");
  if (payment.vatSettlement) throw new RefundError("A payment to or from HMRC cannot be marked as a refund");
  return true;
}
