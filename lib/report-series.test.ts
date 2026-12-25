import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { averageMonthlySpend, buildMonthlySeries, buildReportChartAxis, categoryBreakdown } from "./report-series";

describe("buildMonthlySeries", () => {
  it("covers custom ranges longer than 36 months without truncation", () => {
    const series = buildMonthlySeries(
      [],
      "2022-01-01",
      "2026-01-01",
      new Date("2026-01-10T00:00:00"),
    );

    assert.equal(series.length, 49);
    assert.equal(series[0]?.key, "2022-01");
    assert.equal(series.at(-1)?.key, "2026-01");
    assert.equal(series.at(-1)?.isCurrent, true);
  });

  it("fills missing months while preserving returned totals", () => {
    const series = buildMonthlySeries(
      [
        {
          month: "2026-02",
          income: 1000,
          expenses: 400,
          givings: 100,
        },
      ],
      "2026-01-15",
      "2026-03-20",
      new Date("2026-03-01T00:00:00"),
    );

    assert.deepEqual(
      series.map(({ key, income, expenses, givings }) => ({
        key,
        income,
        expenses,
        givings,
      })),
      [
        { key: "2026-01", income: 0, expenses: 0, givings: 0 },
        { key: "2026-02", income: 1000, expenses: 400, givings: 100 },
        { key: "2026-03", income: 0, expenses: 0, givings: 0 },
      ],
    );
  });
});

describe("buildReportChartAxis", () => {
  it("targets the correct report values when the opening and closing months have the same display label", () => {
    const series = buildMonthlySeries(
      [{ month: "2026-11", expenses: 42.35, givings: 12.75, income: 82.5 }],
      "2025-11-25",
      "2026-11-25",
      new Date("2026-11-25T00:00:00"),
    );
    const { dataKey, tickFormatter } = buildReportChartAxis(series);
    const firstKey = series[0][dataKey];
    const lastKey = series[series.length - 1][dataKey];

    assert.equal(tickFormatter(firstKey), "Nov");
    assert.equal(tickFormatter(lastKey), "Nov");
    assert.equal(new Set(series.map((point) => point[dataKey])).size, series.length);
    assert.deepEqual(
      series.find((point) => point[dataKey] === lastKey),
      { key: "2026-11", label: "Nov", expenses: 42.35, givings: 12.75, income: 82.5, isCurrent: true },
    );
  });
});

describe("averageMonthlySpend", () => {
  const year = { startDate: "2025-12-25", endDate: "2026-12-24" };

  it("leaves out months before the first record", () => {
    assert.equal(averageMonthlySpend(10_500, year, "2026-08-01"), 2_100);
    assert.equal(averageMonthlySpend(900, year, "2026-12-20"), 900);
  });

  it("divides a full period by its own length", () => {
    assert.equal(averageMonthlySpend(12_000, year, "2024-03-10"), 1_000);
    assert.equal(
      averageMonthlySpend(3_000, { startDate: "2026-09-25", endDate: "2026-12-24" }, "2024-03-10"),
      1_000,
    );
    assert.equal(
      averageMonthlySpend(700, { startDate: "2026-12-18", endDate: "2026-12-24" }, "2024-03-10"),
      700,
    );
  });

  it("is zero without records or before the first one", () => {
    assert.equal(averageMonthlySpend(0, year, null), 0);
    assert.equal(averageMonthlySpend(0, year, "2027-01-01"), 0);
  });
});

describe("categoryBreakdown", () => {
  it("keeps a category below zero in sight, out of every share", () => {
    const names = ["Rent", "Food", "Fuel", "Books", "Gifts", "Post"];
    const { largest, belowZero } = categoryBreakdown([
      ...names.map((name, index) => ({ name, value: 60 - index * 10 })), { name: "Shopping", value: -20 },
    ]);
    assert.deepEqual(largest.map(({ name, share }) => [name, share]), [["Rent", 29], ["Food", 24], ["Fuel", 19], ["Books", 14], ["Gifts", 10]]);
    assert.deepEqual(belowZero, [{ name: "Shopping", value: -20 }]);
  });

  it("has no shares when nothing is above zero", () => {
    assert.deepEqual(categoryBreakdown([{ name: "Shopping", value: -20 }]), { largest: [], belowZero: [{ name: "Shopping", value: -20 }] });
    assert.deepEqual(categoryBreakdown([]), { largest: [], belowZero: [] });
  });
});
