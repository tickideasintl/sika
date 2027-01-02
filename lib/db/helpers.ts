/**
 * Pure helper functions extracted from service modules for testability.
 *
 * These contain zero DB / IO dependencies.
 */

import type { DefaultCategory, TransactionType } from "./default-categories";

// ─── Analytics date range helpers ────────────────────────────────────────────

export type Period =
  | "week"
  | "weekly"
  | "month"
  | "monthly"
  | "quarter"
  | "quarterly"
  | "year"
  | "yearly"
  | "this-year"
  | "last-year"
  | "custom";

export interface DateRange {
  startDate: string;
  endDate: string;
}

export type ComparisonMode = "previous-period" | "previous-year";

function parseUtcDate(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

export function formatUtcDate(date: Date) {
  return date.toISOString().split("T")[0];
}

export function addUtcDays(date: string, days: number) {
  const next = parseUtcDate(date);
  next.setUTCDate(next.getUTCDate() + days);
  return formatUtcDate(next);
}

/** Move by whole months, staying on the last day when the target month is shorter. */
export function addUtcMonths(date: string, months: number) {
  const current = parseUtcDate(date);
  const year = current.getUTCFullYear();
  const month = current.getUTCMonth() + months;
  const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return formatUtcDate(
    new Date(Date.UTC(year, month, Math.min(current.getUTCDate(), lastDayOfMonth))),
  );
}

/** Inclusive reporting year containing a civil date. Month numbers run from 1 to 12. */
export function workspaceYear(date: string, yearEndMonth: number): DateRange {
  const anchor = parseUtcDate(date);
  const endYear = anchor.getUTCFullYear() + (anchor.getUTCMonth() >= yearEndMonth ? 1 : 0);
  // The one-based end month is also the zero-based index of the following month.
  return {
    startDate: formatUtcDate(new Date(Date.UTC(endYear - 1, yearEndMonth, 1))),
    endDate: formatUtcDate(new Date(Date.UTC(endYear, yearEndMonth, 0))),
  };
}

/** The `months` whole months ending on `endDate`. */
function trailingMonths(endDate: string, months: number): DateRange {
  return { startDate: addUtcDays(addUtcMonths(endDate, -months), 1), endDate };
}

/**
 * The last `months` calendar months to have finished before `today`. Use these
 * for monthly averages: a rolling month can hold two month-end paydays, or none.
 */
export function completedMonths(today: string, months: number): DateRange {
  const thisMonth = `${today.slice(0, 7)}-01`;
  return { startDate: addUtcMonths(thisMonth, -months), endDate: addUtcDays(thisMonth, -1) };
}

/** Calendar days a range covers, counting both ends. */
export function countDays(range: DateRange) {
  return Math.round(
    (parseUtcDate(range.endDate).getTime() - parseUtcDate(range.startDate).getTime()) / 86_400_000,
  ) + 1;
}

/**
 * Resolve a named period to a concrete date range. Both ends are included, so
 * a week is today and the six days before it, and a month is thirty days.
 * A quarter and a year are whole months: three and twelve.
 * For "custom", startDate/endDate must be supplied by the caller.
 */
export function getDateRange(
  period: Period,
  custom?: Partial<DateRange>,
  endDate = formatUtcDate(new Date()),
  yearEndMonth = 12,
): DateRange {
  if (period === "custom" && custom?.startDate && custom?.endDate) {
    return { startDate: custom.startDate, endDate: custom.endDate };
  }

  const start = parseUtcDate(endDate);

  switch (period) {
    case "this-year":
      return { startDate: workspaceYear(endDate, yearEndMonth).startDate, endDate };
    case "last-year": {
      const current = workspaceYear(endDate, yearEndMonth);
      return workspaceYear(addUtcDays(current.startDate, -1), yearEndMonth);
    }
    case "week":
    case "weekly":
      start.setUTCDate(start.getUTCDate() - 6);
      break;
    case "quarter":
    case "quarterly":
      return trailingMonths(endDate, 3);
    case "year":
    case "yearly":
      return trailingMonths(endDate, 12);
    case "month":
    case "monthly":
    default:
      start.setUTCDate(start.getUTCDate() - 29);
      break;
  }

  return { startDate: formatUtcDate(start), endDate };
}

export function getPreviousDateRange(range: DateRange): DateRange {
  const previousEnd = addUtcDays(range.startDate, -1);

  return {
    startDate: addUtcDays(previousEnd, -(countDays(range) - 1)),
    endDate: previousEnd,
  };
}

function subtractUtcYear(date: string) {
  return addUtcMonths(date, -12);
}

export function getComparisonDateRange(
  range: DateRange,
  mode: ComparisonMode,
  period?: Period,
): DateRange {
  // A full year ends just before the next one starts, even across a leap day.
  const completeYear = period === "this-year" &&
    addUtcDays(range.endDate, 1) === addUtcMonths(range.startDate, 12);
  if (period === "last-year" || completeYear) {
    return { startDate: subtractUtcYear(range.startDate), endDate: addUtcDays(range.startDate, -1) };
  }
  if (period === "this-year" || mode === "previous-year") {
    return {
      startDate: subtractUtcYear(range.startDate),
      endDate: subtractUtcYear(range.endDate),
    };
  }

  return getPreviousDateRange(range);
}

// ─── Budget usage math ──────────────────────────────────────────────────────

export interface BudgetUsage {
  spent: number;
  remaining: number;
  percentUsed: number;
}

/**
 * Given a budget's total amount and how much has been spent,
 * return the remaining amount and percentage used.
 *
 * - `remaining` can be negative (over-budget).
 * - `percentUsed` is 0 when budgetAmount is 0 (avoid division by zero).
 */
export function computeBudgetUsage(
  budgetAmount: number,
  spent: number,
): BudgetUsage {
  const remaining = budgetAmount - spent;
  const percentUsed =
    budgetAmount > 0 ? (spent / budgetAmount) * 100 : 0;
  return { spent, remaining, percentUsed };
}

// ─── Default-category diff ──────────────────────────────────────────────────

export interface CategoryDiff {
  /** Categories that need to be inserted (not yet present). */
  missing: DefaultCategory[];
}

/**
 * Compare a list of existing category names against a set of defaults
 * and return the ones that are missing. Case-insensitive comparison.
 */
export function getMissingDefaults(
  existingNames: string[],
  defaults: DefaultCategory[],
): CategoryDiff {
  const existing = new Set(existingNames.map((n) => n.toLowerCase()));
  const missing = defaults.filter(
    (cat) => !existing.has(cat.name.toLowerCase()),
  );
  return { missing };
}

/**
 * Convenience: run `getMissingDefaults` for every transaction type at once.
 */
export function getMissingDefaultsByType(
  existingByType: Record<TransactionType, string[]>,
  allDefaults: Record<TransactionType, DefaultCategory[]>,
): Record<TransactionType, CategoryDiff> {
  const types: TransactionType[] = ["expense", "giving", "income"];
  const result = {} as Record<TransactionType, CategoryDiff>;
  for (const t of types) {
    result[t] = getMissingDefaults(
      existingByType[t] ?? [],
      allDefaults[t] ?? [],
    );
  }
  return result;
}
