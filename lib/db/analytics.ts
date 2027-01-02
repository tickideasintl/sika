import { and, desc, eq, gte, inArray, isNull, lte, min, ne, not, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  transactions,
  debtPayments,
  debtStatements,
  debtsCredits,
  financialAccounts,
  goals,
} from "@/db/schema";
import { getYearEndMonth } from "./workspaces";
import { getCostOfBorrowing } from "./debt-statements";
import { balanceAt } from "./financial-accounts";
import { getMonthlyTotal as getRecurringMonthlyTotal } from "./recurring-outgoings";
import { getSafeToSpendReserves } from "./stewardship-allocations";
import { countedAmount, countsAsType } from "./refunds";
import { getVatRefundOwed } from "./vat";
import {
  analyticsQuerySchema,
  workspaceIdSchema,
} from "./validation";
import {
  addUtcDays,
  completedMonths,
  countDays,
  formatUtcDate,
  getComparisonDateRange,
  getDateRange,
} from "./helpers";
import type { ComparisonMode, Period, DateRange } from "./helpers";

// Re-export so existing consumers don't break
export { getDateRange };
export type { Period, DateRange };

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CategoryAggregate {
  name: string;
  value: number;
}

export interface DailyTrend {
  date: string;
  expenses: number;
  givings: number;
  income: number;
}

export interface MonthlyTrend {
  month: string;
  expenses: number;
  givings: number;
  income: number;
}

export interface Runway {
  /** Null when cash is not running down. */
  days: number | null;
  /** Completed months of balance history the pace is measured over. */
  basisMonths: number;
}

export interface SpendingPrediction {
  /** Null until the first completed month of records. */
  projectedMonthlyExpenses: number | null;
  projectedMonthlyIncome: number | null;
  /** Null when the records cannot support a figure. */
  runway: Runway | null;
  /** Null until there are two completed months of records to compare. */
  trendDirection: "improving" | "stable" | "declining" | null;
  insight: string;
}

export interface SafeToSpendBreakdown {
  available: number;
  committedExpenses: number;
  activeGoalsAllocation: number;
  stewardshipReserves: number;
  /** Left out of `available` like all VAT, but not back in the bank yet. */
  vatRefundOwed: number;
  remaining: number;
}

export interface AnalyticsResult {
  totalExpenses: number;
  totalGivings: number;
  totalIncome: number;
  netBalance: number;
  safeToSpend: number;
  safeToSpendBreakdown: SafeToSpendBreakdown;
  spendingPrediction: SpendingPrediction;
  transactionCount: number;
  expensesByCategoryArray: CategoryAggregate[];
  givingsByCategoryArray: CategoryAggregate[];
  incomeByCategoryArray: CategoryAggregate[];
  dailyTrends: DailyTrend[];
  monthlyTrends: MonthlyTrend[];
  period: DateRange;
  previousPeriod: DateRange;
  comparisonMode: ComparisonMode;
  comparisons: {
    expensesChange: number | null;
    givingsChange: number | null;
    incomeChange: number | null;
    netBalanceChange: number | null;
    transactionCountChange: number | null;
  };
  /** Always 0: Recurring money settles only through Transactions. */
  outgoingPaymentsTotal: number;
  /** The day this workspace's records begin, or null when it has none. */
  firstRecordDate: string | null;
  /**
   * Debt payments logged this period and included in totalExpenses. Leaves out
   * debts whose payments the user says are already in their transactions.
   */
  debtPaymentsTotal: number;
  /**
   * Interest and fees charged on statements closing this period.
   *
   * Deliberately NOT part of totalExpenses: the debt payment, or the transactions
   * that already record it, is the expense and the interest is inside it. This is the cost of carrying
   * the debt, reported on its own line.
   */
  costOfBorrowing: CostOfBorrowing;
}

export interface CostOfBorrowing {
  interest: number;
  fees: number;
  total: number;
  statements: number;
}

interface TotalsSummary {
  totalExpenses: number;
  totalGivings: number;
  totalIncome: number;
  transactionCount: number;
}

/**
 * Debt payments that count as spending. Everything here that turns a payment
 * into an expense must use this, so a debt whose payments are already recorded
 * as transactions is left out of every figure and not just some.
 */
function countedDebtPayments(workspaceId: string) {
  return and(
    eq(debtsCredits.workspaceId, workspaceId),
    eq(debtsCredits.paymentsInTransactions, false),
  );
}

async function getTotalsForRange(
  workspaceId: string,
  range: DateRange,
): Promise<TotalsSummary> {
  const where = and(
    eq(transactions.workspaceId, workspaceId),
    gte(transactions.date, range.startDate),
    lte(transactions.date, range.endDate),
  );

  const typeTotals = await db
    .select({
      type: countsAsType,
      total: sql<string>`coalesce(sum(${countedAmount}), 0)`,
      cnt: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(where)
    .groupBy(countsAsType);

  let totalExpenses = 0;
  let totalGivings = 0;
  let totalIncome = 0;
  let transactionCount = 0;

  for (const row of typeTotals) {
    const value = Number(row.total);
    transactionCount += row.cnt;
    if (row.type === "expense") totalExpenses = value;
    else if (row.type === "giving") totalGivings = value;
    else if (row.type === "income") totalIncome = value;
  }

  const debtPaymentRows = await db
    .select({
      amount: debtPayments.amount,
    })
    .from(debtPayments)
    .innerJoin(debtsCredits, eq(debtPayments.debtId, debtsCredits.id))
    .where(
      and(
        countedDebtPayments(workspaceId),
        gte(debtPayments.paidAt, range.startDate),
        lte(debtPayments.paidAt, range.endDate),
      ),
    );

  const debtPaymentsTotal = debtPaymentRows.reduce(
    (sum, row) => sum + Number(row.amount),
    0,
  );

  return {
    totalExpenses: totalExpenses + debtPaymentsTotal,
    totalGivings,
    totalIncome,
    transactionCount,
  };
}

function getPercentChange(current: number, previous: number) {
  if (previous === 0) {
    return current === 0 ? 0 : null;
  }

  return ((current - previous) / previous) * 100;
}

// ─── Prediction helpers ─────────────────────────────────────────────────────

/** The day this workspace's records begin, or null when it has none. */
async function getFirstRecordDate(workspaceId: string): Promise<string | null> {
  const [[transaction], [payment]] = await Promise.all([
    db
      .select({ date: min(transactions.date) })
      .from(transactions)
      .where(eq(transactions.workspaceId, workspaceId)),
    db
      .select({ date: min(debtPayments.paidAt) })
      .from(debtPayments)
      .innerJoin(debtsCredits, eq(debtPayments.debtId, debtsCredits.id))
      .where(countedDebtPayments(workspaceId)),
  ]);

  return [transaction.date, payment.date].filter((date) => date !== null).sort()[0] ?? null;
}

const HISTORY_MONTHS = 3;
const CASH_ACCOUNT_TYPES = ["checking", "savings", "cash"] as const;

/**
 * Debts that no purchase is ever charged to, so "already in my transactions" can
 * only mean the payments themselves. On a card it can also mean the purchases,
 * which says nothing about whether the payment has left the bank balance.
 */
const PAYMENT_ONLY_DEBT_TYPES = ["loan", "mortgage"] as const;

/** Completed calendar months that begin on or after `firstDate`, up to `limit`. */
function monthsOfHistory(firstDate: string, today: string, limit: number) {
  let months = limit;
  while (months > 0 && completedMonths(today, months).startDate < firstDate) months--;
  return months;
}

/**
 * Compare the last completed month with up to three before it, whatever period
 * the report shows. Only months the workspace has records for take part, so a
 * new workspace gets no projection, then a projection, then a trend.
 */
async function getSpendingPrediction(
  workspaceId: string,
  firstRecordDate: string | null,
  today: string,
): Promise<SpendingPrediction> {
  const runway = await getRunway(workspaceId, today);
  const months = firstRecordDate
    ? monthsOfHistory(firstRecordDate, today, HISTORY_MONTHS + 1)
    : 0;
  if (months === 0) {
    return {
      projectedMonthlyExpenses: null,
      projectedMonthlyIncome: null,
      runway,
      trendDirection: null,
      insight: "Not enough history yet. Projections start after your first full month.",
    };
  }

  const latestRange = completedMonths(today, 1);
  const latest = await getTotalsForRange(workspaceId, latestRange);
  const baselineMonths = months - 1;
  if (baselineMonths === 0) {
    return {
      projectedMonthlyExpenses: latest.totalExpenses,
      projectedMonthlyIncome: latest.totalIncome,
      runway,
      trendDirection: null,
      insight: "Based on last month alone. A trend needs one more full month.",
    };
  }

  const baseline = await getTotalsForRange(
    workspaceId,
    completedMonths(latestRange.startDate, baselineMonths),
  );
  const baselineIncome = baseline.totalIncome / baselineMonths;
  const baselineExpenses = baseline.totalExpenses / baselineMonths;

  // Blend the latest month with the baseline (70% latest, 30% baseline)
  const projectedMonthlyIncome = latest.totalIncome * 0.7 + baselineIncome * 0.3;
  const projectedMonthlyExpenses = latest.totalExpenses * 0.7 + baselineExpenses * 0.3;

  // Refunds can take a baseline below zero, where dividing by it would turn a rise into a fall.
  const trend = (now: number, before: number) => (before < 0 ? (now > before ? Infinity : now < before ? 0 : 1) : now / before);
  const incomeTrend = trend(projectedMonthlyIncome, baselineIncome);
  const expenseTrend = trend(projectedMonthlyExpenses, baselineExpenses);

  let trendDirection: "improving" | "stable" | "declining";
  let insight: string;

  if (incomeTrend > 1.1 && expenseTrend < 0.95) {
    trendDirection = "improving";
    insight = "Income up, spending down — great momentum!";
  } else if (expenseTrend > 1.15) {
    trendDirection = "declining";
    insight = "Spending is trending higher than usual.";
  } else if (incomeTrend < 0.85) {
    trendDirection = "declining";
    insight = "Income is lower than your recent average.";
  } else {
    trendDirection = "stable";
    insight = "Spending and income are tracking normally.";
  }

  return {
    projectedMonthlyExpenses: Math.round(projectedMonthlyExpenses * 100) / 100,
    projectedMonthlyIncome: Math.round(projectedMonthlyIncome * 100) / 100,
    runway,
    trendDirection,
    insight,
  };
}

/**
 * How long the money in cash accounts lasts at the pace it has been falling.
 *
 * Both halves come from account balances, so giving and card payments count and
 * a payment also logged against a debt is not counted twice. Returns null when
 * the balances cannot be trusted to show the whole picture: no cash account,
 * no completed month of balances, more than one currency, transactions left off
 * every account, or debt payments, which carry no account and so may or may not
 * be in a balance. Loan and mortgage payments the user says are already in their
 * transactions are in the balance, so those do not hold it back.
 */
async function getRunway(workspaceId: string, today: string): Promise<Runway | null> {
  const accounts = await db
    .select()
    .from(financialAccounts)
    .where(
      and(
        eq(financialAccounts.workspaceId, workspaceId),
        eq(financialAccounts.accountClass, "asset"),
        inArray(financialAccounts.accountType, [...CASH_ACCOUNT_TYPES]),
        lte(financialAccounts.openingDate, today),
      ),
    );
  if (!accounts.some((account) => account.isActive)) return null;
  if (new Set(accounts.map((account) => account.currency)).size > 1) return null;

  const firstOpening = accounts.map((account) => account.openingDate).sort()[0];
  const basisMonths = monthsOfHistory(firstOpening, today, HISTORY_MONTHS);
  if (basisMonths === 0) return null;
  const range = completedMonths(today, basisMonths);

  const [[unassigned], [debtPayment]] = await Promise.all([
    db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          isNull(transactions.accountId),
          ne(transactions.status, "pending"),
          gte(transactions.date, range.startDate),
          lte(transactions.date, today),
        ),
      )
      .limit(1),
    db
      .select({ id: debtPayments.id })
      .from(debtPayments)
      .innerJoin(debtsCredits, eq(debtPayments.debtId, debtsCredits.id))
      .where(
        and(
          eq(debtsCredits.workspaceId, workspaceId),
          not(
            and(
              eq(debtsCredits.paymentsInTransactions, true),
              inArray(debtsCredits.debtType, [...PAYMENT_ONLY_DEBT_TYPES]),
            )!,
          ),
          gte(debtPayments.paidAt, range.startDate),
          lte(debtPayments.paidAt, today),
        ),
      )
      .limit(1),
  ]);
  if (unassigned || debtPayment) return null;

  const balances = await Promise.all(
    accounts.map(async (account) => ({
      isActive: account.isActive,
      before: await balanceAt(account, addUtcDays(range.startDate, -1)),
      after: await balanceAt(account, range.endDate),
      now: await balanceAt(account, today),
    })),
  );
  const available = balances.reduce((sum, { isActive, now }) => sum + (isActive ? now : 0), 0);
  const fall = balances.reduce((sum, { before, after }) => sum + before - after, 0);

  if (available < 0.01) return { days: 0, basisMonths };
  return {
    days: fall < 0.01 ? null : Math.floor((available * countDays(range)) / fall),
    basisMonths,
  };
}

async function getActiveGoalsAllocation(
  workspaceId: string,
): Promise<number> {
  const activeGoals = await db
    .select({
      targetAmount: goals.targetAmount,
      currentAmount: goals.currentAmount,
    })
    .from(goals)
    .where(
      and(
        eq(goals.workspaceId, workspaceId),
        eq(goals.isActive, true),
      ),
    );

  // Calculate remaining to save across all active goals
  return activeGoals.reduce((sum, goal) => {
    const remaining = Math.max(0, Number(goal.targetAmount) - Number(goal.currentAmount));
    return sum + remaining;
  }, 0);
}

async function getCommittedMonthlyExpenses(
  workspaceId: string,
): Promise<number> {
  const { total: totalOutgoings } = await getRecurringMonthlyTotal(workspaceId);

  // Minimum debt payments, preferring the latest statement's actual figure over
  // the estimate typed in at setup so this matches the debts page total.
  const latestStatement = db
    .selectDistinctOn([debtStatements.debtId], {
      debtId: debtStatements.debtId,
      minimumPayment: debtStatements.minimumPayment,
    })
    .from(debtStatements)
    .orderBy(desc(debtStatements.debtId), desc(debtStatements.periodEnd))
    .as("latest_statement");

  const debts = await db
    .select({
      minimumPayment: sql<string | null>`coalesce(${latestStatement.minimumPayment}, ${debtsCredits.minimumPayment})`,
    })
    .from(debtsCredits)
    .leftJoin(latestStatement, eq(latestStatement.debtId, debtsCredits.id))
    .where(
      and(
        eq(debtsCredits.workspaceId, workspaceId),
        eq(debtsCredits.isActive, true),
      ),
    );

  const totalMinPayments = debts.reduce(
    (sum, d) => sum + (d.minimumPayment ? Number(d.minimumPayment) : 0),
    0,
  );

  return totalOutgoings + totalMinPayments;
}

// ─── Service functions ───────────────────────────────────────────────────────

/**
 * Full analytics payload that mirrors the existing `/api/analytics` response.
 * All aggregation is done in SQL where possible. Transactions count without their
 * VAT, and a refund counts below zero in what it undoes; runway follows account balances, which keep the full amount.
 *
 * Now also includes:
 * - Logged outgoing payments as expenses (category: "Recurring Outgoings" or their outgoing category)
 * - Debt payments as expenses (category: "Debt Payments"), except for debts whose
 *   payments are already in the user's transactions
 * - Cost of borrowing (statement interest + fees), reported beside expenses, never inside them
 */
export async function getAnalytics(
  workspaceId: string,
  period: Period,
  custom?: Partial<DateRange>,
  comparisonMode: ComparisonMode = "previous-period",
): Promise<AnalyticsResult> {
  workspaceIdSchema.parse(workspaceId);
  analyticsQuerySchema.parse({
    period,
    startDate: custom?.startDate,
    endDate: custom?.endDate,
    comparison: comparisonMode,
  });
  const workspacePeriod = period === "this-year" || period === "last-year";
  const range = workspacePeriod
    ? getDateRange(period, undefined, custom?.endDate, await getYearEndMonth(workspaceId))
    : getDateRange(period, custom);
  const previousRange = getComparisonDateRange(range, comparisonMode, period);

  const where = and(
    eq(transactions.workspaceId, workspaceId),
    gte(transactions.date, range.startDate),
    lte(transactions.date, range.endDate),
  );

  // 1. Totals by type (single query)
  const typeTotals = await db
    .select({
      type: countsAsType,
      total: sql<string>`coalesce(sum(${countedAmount}), 0)`,
      recordedTotal: sql<string>`coalesce(sum(${countedAmount}) filter (where ${transactions.status} <> 'pending'), 0)`,
      cnt: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(where)
    .groupBy(countsAsType);

  let totalExpenses = 0;
  let totalGivings = 0;
  let totalIncome = 0;
  let transactionCount = 0;
  let recordedBalance = 0;

  for (const row of typeTotals) {
    const v = Number(row.total);
    recordedBalance += Number(row.recordedTotal) * (row.type === "income" ? 1 : -1);
    transactionCount += row.cnt;
    if (row.type === "expense") totalExpenses = v;
    else if (row.type === "giving") totalGivings = v;
    else if (row.type === "income") totalIncome = v;
  }

  // 2. By-category aggregates (single query)
  const catAggs = await db
    .select({
      type: countsAsType,
      category: transactions.category,
      total: sql<string>`coalesce(sum(${countedAmount}), 0)`,
    })
    .from(transactions)
    .where(where)
    .groupBy(countsAsType, transactions.category);

  const expensesByCategoryArray: CategoryAggregate[] = [];
  const givingsByCategoryArray: CategoryAggregate[] = [];
  const incomeByCategoryArray: CategoryAggregate[] = [];

  for (const row of catAggs) {
    // HMRC payments and import VAT come to nothing, so a category of only those has nothing to show.
    if (Number(row.total) === 0) continue;
    const entry = { name: row.category, value: Number(row.total) };
    if (row.type === "expense") expensesByCategoryArray.push(entry);
    else if (row.type === "giving") givingsByCategoryArray.push(entry);
    else if (row.type === "income") incomeByCategoryArray.push(entry);
  }

  const outgoingPaymentsTotal = 0;

  // Debt payments as expenses.

  //
  // The payment is the expense, not the interest on the statement. Sika counts
  // cash leaving the bank; the interest charged is already inside that figure,
  // so adding it here would double-count. Interest is reported separately as
  // cost of borrowing (see `getCostOfBorrowing` in lib/db/debt-statements.ts).
  const debtPaymentRows = await db
    .select({
      amount: debtPayments.amount,
      paidAt: debtPayments.paidAt,
    })
    .from(debtPayments)
    .innerJoin(debtsCredits, eq(debtPayments.debtId, debtsCredits.id))
    .where(
      and(
        countedDebtPayments(workspaceId),
        gte(debtPayments.paidAt, range.startDate),
        lte(debtPayments.paidAt, range.endDate),
      ),
    );

  let debtPaymentsTotal = 0;
  for (const row of debtPaymentRows) {
    debtPaymentsTotal += Number(row.amount);
  }

  if (debtPaymentsTotal > 0) {
    const existing = expensesByCategoryArray.find((c) => c.name === "Debt Payments");
    if (existing) {
      existing.value += debtPaymentsTotal;
    } else {
      expensesByCategoryArray.push({ name: "Debt Payments", value: debtPaymentsTotal });
    }
    totalExpenses += debtPaymentsTotal;
  }

  // Sort each descending by value
  expensesByCategoryArray.sort((a, b) => b.value - a.value);
  givingsByCategoryArray.sort((a, b) => b.value - a.value);
  incomeByCategoryArray.sort((a, b) => b.value - a.value);

  // 5. Daily trends (single query — transactions only for now)
  const dailyRows = await db
    .select({
      date: transactions.date,
      type: countsAsType,
      total: sql<string>`coalesce(sum(${countedAmount}), 0)`,
    })
    .from(transactions)
    .where(where)
    .groupBy(transactions.date, countsAsType)
    .orderBy(transactions.date);

  const dailyMap = new Map<string, DailyTrend>();
  for (const row of dailyRows) {
    let entry = dailyMap.get(row.date);
    if (!entry) {
      entry = { date: row.date, expenses: 0, givings: 0, income: 0 };
      dailyMap.set(row.date, entry);
    }
    const v = Number(row.total);
    if (row.type === "expense") entry.expenses = v;
    else if (row.type === "giving") entry.givings = v;
    else if (row.type === "income") entry.income = v;
  }

  // Merge debt payments into daily trends
  for (const row of debtPaymentRows) {
    const date = row.paidAt;
    let entry = dailyMap.get(date);
    if (!entry) {
      entry = { date, expenses: 0, givings: 0, income: 0 };
      dailyMap.set(date, entry);
    }
    entry.expenses += Number(row.amount);
  }

  const dailyTrends = Array.from(dailyMap.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );

  // 6. Monthly trends (derived from daily for consistency)
  const monthlyMap = new Map<string, MonthlyTrend>();
  for (const day of dailyTrends) {
    const monthKey = day.date.slice(0, 7); // YYYY-MM
    let entry = monthlyMap.get(monthKey);
    if (!entry) {
      entry = { month: monthKey, expenses: 0, givings: 0, income: 0 };
      monthlyMap.set(monthKey, entry);
    }
    entry.expenses += day.expenses;
    entry.givings += day.givings;
    entry.income += day.income;
  }
  const monthlyTrends = Array.from(monthlyMap.values()).sort((a, b) =>
    a.month.localeCompare(b.month),
  );

  const previousTotals = await getTotalsForRange(workspaceId, previousRange);
  const netBalance = totalIncome - totalExpenses - totalGivings;
  const previousNetBalance =
    previousTotals.totalIncome - previousTotals.totalExpenses - previousTotals.totalGivings;

  const firstRecordDate = await getFirstRecordDate(workspaceId);
  const spendingPrediction = await getSpendingPrediction(
    workspaceId,
    firstRecordDate,
    formatUtcDate(new Date()),
  );
  const hasPreviousPeriod =
    firstRecordDate !== null && firstRecordDate <= previousRange.startDate;
  const compare = (current: number, previous: number) =>
    hasPreviousPeriod ? getPercentChange(current, previous) : null;
  // A percentage of a total that refunds took below zero means nothing.
  const compareTotal = (current: number, previous: number) => (previous < 0 ? null : compare(current, previous));

  const costOfBorrowing = await getCostOfBorrowing(workspaceId, range);

  // Calculate safe-to-spend breakdown
  const [committedExpenses, activeGoalsAllocation, stewardshipReserves, vatRefundOwed] = await Promise.all([
    getCommittedMonthlyExpenses(workspaceId),
    getActiveGoalsAllocation(workspaceId),
    getSafeToSpendReserves(workspaceId, range.endDate),
    getVatRefundOwed(workspaceId, range.endDate),
  ]);
  const safeToSpend = recordedBalance - debtPaymentsTotal;
  const safeToSpendBreakdown: SafeToSpendBreakdown = {
    available: safeToSpend,
    committedExpenses,
    activeGoalsAllocation,
    stewardshipReserves,
    vatRefundOwed,
    remaining: Math.max(
      0,
      safeToSpend - committedExpenses - activeGoalsAllocation - stewardshipReserves - vatRefundOwed,
    ),
  };

  return {
    totalExpenses,
    totalGivings,
    totalIncome,
    netBalance,
    safeToSpend,
    safeToSpendBreakdown,
    spendingPrediction,
    transactionCount,
    expensesByCategoryArray,
    givingsByCategoryArray,
    incomeByCategoryArray,
    dailyTrends,
    monthlyTrends,
    period: range,
    previousPeriod: previousRange,
    comparisonMode,
    comparisons: {
      expensesChange: compareTotal(totalExpenses, previousTotals.totalExpenses),
      givingsChange: compare(totalGivings, previousTotals.totalGivings),
      incomeChange: compareTotal(totalIncome, previousTotals.totalIncome),
      netBalanceChange: compare(netBalance, previousNetBalance),
      transactionCountChange: compare(transactionCount, previousTotals.transactionCount),
    },
    firstRecordDate,
    outgoingPaymentsTotal,
    debtPaymentsTotal,
    costOfBorrowing,
  };
}
