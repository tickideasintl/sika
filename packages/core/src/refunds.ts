import type { TransactionType } from "./schemas";

/**
 * How a refund counts. This is the one rule behind every total of income or spending.
 *
 * A payment's type is the direction the money moved, and that never changes. Marking it
 * as a refund says it undoes money that moved the other way:
 *
 *   - Money back on something bought came in, and lowers spending in its category.
 *   - Money paid back to a client went out, and lowers income in its category.
 *
 * It counts on the day it moved, below zero, so an earlier month never changes. Account
 * balances, transfers and matching follow the direction and ignore the mark.
 */
export interface MaybeRefund {
  type: TransactionType;
  isRefund?: boolean;
}

/** Whether a payment counts as income, spending or giving. */
export function countsAs({ type, isRefund }: MaybeRefund): TransactionType {
  if (!isRefund || type === "giving") return type;
  return type === "income" ? "expense" : "income";
}

/** What a payment adds to that total: below zero for a refund. */
export const countedAmount = (amount: number, { isRefund }: Pick<MaybeRefund, "isRefund">) =>
  isRefund ? -amount : amount;
