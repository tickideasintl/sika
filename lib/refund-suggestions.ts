import { formatCurrency, formatDate } from "@/lib/utils";
import type { TransactionType } from "@/types";

/**
 * Which payments look like refunds, and what they may be refunds of. Only ever a
 * suggestion: a wrong guess would move spending or income without anyone asking.
 */

export interface RefundCandidate {
  type: TransactionType;
  payee: string | null;
  notes?: string | null;
  amount: number;
  date: string;
}

export interface EarlierPayment extends RefundCandidate {
  category: string;
}

export interface RefundSuggestion {
  /** Null when it looks like a refund and nothing says of what. */
  category: string | null;
  /** Why, in a sentence for the user. */
  reason: string;
}

/** Shops rarely take anything back after this long. */
export const REFUND_WINDOW_DAYS = 180;

const REFUND_WORDS = /\b(?:refund(?:s|ed)?|reversal|reversed|chargeback)\b/gi;
/** Shorter names turn up inside others by chance. */
const SHORTEST_PART = 4;

const saysRefund = ({ payee, notes }: RefundCandidate) => [payee, notes].some((text) => text != null && text.search(REFUND_WORDS) >= 0);
/** Many bank files give only a description, which is kept in the notes. */
const nameOf = ({ payee, notes }: RefundCandidate) => payee || notes || "";
const plainName = (payment: RefundCandidate) => nameOf(payment).replace(REFUND_WORDS, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function sameName(one: string, other: string) {
  if (!one || !other) return false;
  const [short, long] = one.length <= other.length ? [one, other] : [other, one];
  return short === long || (short.length >= SHORTEST_PART && long.includes(short));
}

const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** The day the search for what a payment undoes goes back to. */
export const refundWindowStart = (date: string) => daysBefore(date, REFUND_WINDOW_DAYS);

export function suggestRefund(
  payment: RefundCandidate,
  earlier: readonly EarlierPayment[],
  currency: string,
): RefundSuggestion | null {
  if (payment.type === "giving") return null;
  const says = saysRefund(payment);
  const name = plainName(payment);
  const other = payment.type === "income" ? "expense" : "income";
  const from = refundWindowStart(payment.date);
  const possible = earlier
    .filter((row) => row.type === other && row.date <= payment.date && row.date >= from && sameName(name, plainName(row)))
    // A refund is never for more than was paid. Several purchases can come back at once, but only its own words say so.
    .filter((row) => says || row.amount >= payment.amount)
    .sort((one, two) => Number(two.amount === payment.amount) - Number(one.amount === payment.amount)
      || two.date.localeCompare(one.date));
  const [match] = possible;
  if (match) {
    const money = formatCurrency(match.amount, currency);
    const when = `on ${formatDate(match.date)}, in ${match.category}`;
    return {
      category: match.category,
      reason: other === "expense" ? `You paid ${nameOf(match)} ${money} ${when}.` : `${nameOf(match)} paid you ${money} ${when}.`,
    };
  }
  return says ? { category: null, reason: "Its name or notes say it is a refund." } : null;
}
