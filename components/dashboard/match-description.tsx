import type { MatchOption } from "@/lib/import-matching";
import { formatCalendarDate } from "@/lib/civil-date";
import { formatCurrency } from "@/lib/utils";

const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

export function formatDay(date: string) {
  return formatCalendarDate(date, DAY);
}

/** The record a row or transaction might be the same as, in one line. */
export function describeMatch(option: MatchOption) {
  const text = [option.payee, option.notes].filter(Boolean).join(" · ");
  if (option.kind === "transfer") {
    return [`Transfer with ${option.otherAccountName ?? "another account"}`, formatDay(option.date), formatCurrency(option.amount), text]
      .filter(Boolean).join(" · ");
  }
  return [
    option.kind === "side" ? option.otherAccountName : null,
    formatDay(option.date),
    `${formatCurrency(option.amount)} ${option.type === "income" ? "in" : "out"}`,
    text || option.category,
    option.kind === "unassigned" ? "No account yet" : null,
  ].filter(Boolean).join(" · ");
}
