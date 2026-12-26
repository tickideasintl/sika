import type { TransactionType } from "@/types";

/** Said beside a total that refunds have taken below zero, which is right but surprising. */
const BELOW_ZERO = { expense: "More refunded than spent", income: "More paid back than received" } as const;

export const belowZeroNote = (type: TransactionType, total: number) =>
  total < 0 && type !== "giving" ? BELOW_ZERO[type] : null;

/** How much of a bar to fill. A total below zero fills none of it. */
export const barFill = (percentage: number) => Math.min(100, Math.max(0, percentage));

/** The words for marking a refund, by the way the money moved. */
export const REFUND_COPY = {
  income: {
    label: "This is a refund",
    effect: "Money back on something you bought. It lowers spending in its category instead of counting as income.",
    category: "What it was spent on",
  },
  expense: {
    label: "This is a refund to a client",
    effect: "Money you paid back. It lowers income in its category instead of counting as spending.",
    category: "The income it came from",
  },
} as const satisfies Record<Exclude<TransactionType, "giving">, { label: string; effect: string; category: string }>;
