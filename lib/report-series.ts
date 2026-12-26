import { addUtcMonths } from "@/lib/db/helpers";

export interface MonthlyTrend {
  month: string;
  income: number;
  expenses: number;
  givings: number;
}

export interface MonthlySeriesPoint {
  key: string;
  label: string;
  income: number;
  expenses: number;
  givings: number;
  isCurrent: boolean;
}

export function buildReportChartAxis(series: MonthlySeriesPoint[]) {
  const labels = new Map(series.map(({ key, label }) => [key, label]));

  return {
    dataKey: "key" as const,
    tickFormatter: (key: unknown) =>
      typeof key === "string" ? labels.get(key) ?? key : "",
  };
}

export function buildMonthlySeries(
  trends: MonthlyTrend[],
  startDate: string,
  endDate: string,
  currentDate = new Date(),
): MonthlySeriesPoint[] {
  const byMonth = new Map(trends.map((trend) => [trend.month, trend]));
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const currentKey = `${currentDate.getFullYear()}-${String(
    currentDate.getMonth() + 1,
  ).padStart(2, "0")}`;
  const series: MonthlySeriesPoint[] = [];

  while (cursor <= end) {
    const key = `${cursor.getFullYear()}-${String(
      cursor.getMonth() + 1,
    ).padStart(2, "0")}`;
    const trend = byMonth.get(key);

    series.push({
      key,
      label: cursor.toLocaleDateString("en-GB", { month: "short" }),
      income: trend?.income ?? 0,
      expenses: trend?.expenses ?? 0,
      givings: trend?.givings ?? 0,
      isCurrent: key === currentKey,
    });

    cursor.setMonth(cursor.getMonth() + 1);
  }

  return series;
}

export interface CategoryTotal {
  name: string;
  value: number;
}

/**
 * The largest categories, then every one that refunds took below zero, so none is hidden
 * at the end of a long list. A share is of the categories above zero: one below zero has
 * no part of the whole, and would push the others past 100%.
 */
export function categoryBreakdown(categories: readonly CategoryTotal[], limit = 5) {
  const above = categories.filter(({ value }) => value > 0);
  const total = above.reduce((sum, { value }) => sum + value, 0);
  return {
    largest: above.slice(0, limit).map((row) => ({ ...row, share: Math.round((row.value / total) * 100) })),
    belowZero: categories.filter(({ value }) => value < 0),
  };
}

/**
 * Spending per month of the reported period, counting only the part since the
 * user's first record. Months run from the start day, so a trailing twelve
 * months is twelve and not the thirteen calendar months it touches; a month that
 * has begun counts as one.
 */
export function averageMonthlySpend(
  totalExpenses: number,
  period: { startDate: string; endDate: string },
  firstRecordDate: string | null,
) {
  const start =
    firstRecordDate && firstRecordDate > period.startDate ? firstRecordDate : period.startDate;
  let months = 1;
  while (addUtcMonths(start, months) <= period.endDate) months++;
  return totalExpenses / months;
}
