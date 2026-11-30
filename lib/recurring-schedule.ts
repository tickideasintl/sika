/**
 * Pure lifecycle and effective-amount helpers for recurring money schedules.
 *
 * All dates are canonical ISO calendar strings (`YYYY-MM-DD`), so lexicographic
 * comparison is exact and timezone-independent.
 */

export interface ScheduleDateBounds {
  startDate?: string | null;
  endDate?: string | null;
}

export interface AmountChangePoint {
  amount: number;
  effectiveFrom: string;
}

/** True when `date` falls within the schedule's optional [startDate, endDate] bounds. */
export function isDateWithinScheduleBounds(
  date: string,
  bounds: ScheduleDateBounds,
): boolean {
  if (bounds.startDate && date < bounds.startDate) return false;
  if (bounds.endDate && date > bounds.endDate) return false;
  return true;
}

/** True when a schedule is inactive or its end date is strictly before `referenceDate`. */
export function isScheduleEndedAsOf(
  schedule: { isActive: boolean; endDate?: string | null },
  referenceDate: string,
): boolean {
  if (!schedule.isActive) return true;
  return Boolean(schedule.endDate && schedule.endDate < referenceDate);
}

/** True when a schedule is active and `date` falls inside its start/end bounds. */
export function isScheduleActiveOnDate(
  schedule: { isActive: boolean; startDate?: string | null; endDate?: string | null },
  date: string,
): boolean {
  if (!schedule.isActive) return false;
  return isDateWithinScheduleBounds(date, schedule);
}

/**
 * Resolve the effective amount for a recurring schedule on `onDate`.
 * Picks the latest amount change with `effectiveFrom <= onDate`; falls back
 * to `baseAmount` when no change has taken effect yet.
 */
export function resolveEffectiveAmount(
  baseAmount: number,
  changes: readonly AmountChangePoint[],
  onDate: string,
): number {
  let latest: AmountChangePoint | null = null;
  for (const change of changes) {
    if (change.effectiveFrom > onDate) continue;
    if (!latest || change.effectiveFrom > latest.effectiveFrom) {
      latest = change;
    }
  }
  return latest ? latest.amount : baseAmount;
}

/** Return the earliest scheduled amount change strictly after `afterDate`, or null. */
export function getNextScheduledAmountChange<T extends AmountChangePoint>(
  changes: readonly T[],
  afterDate: string,
): T | null {
  let next: T | null = null;
  for (const change of changes) {
    if (change.effectiveFrom <= afterDate) continue;
    if (!next || change.effectiveFrom < next.effectiveFrom) {
      next = change;
    }
  }
  return next;
}

/**
 * Extract the day-of-month from a frozen/projected occurrence `due_date`
 * (`YYYY-MM-DD`), falling back to the schedule's `dayOfMonth`.
 */
export function getOccurrenceDueDay(
  dayOfMonth: number,
  dueDate?: string | null,
): number {
  if (dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const parsed = Number(dueDate.slice(8, 10));
    if (parsed >= 1 && parsed <= 31) return parsed;
  }
  return dayOfMonth;
}
