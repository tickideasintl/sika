import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  completedMonths,
  countDays,
  getComparisonDateRange,
  getDateRange,
  getPreviousDateRange,
} from "./helpers";
import type { Period } from "./helpers";

// ─── getDateRange ────────────────────────────────────────────────────────────

describe("getDateRange", () => {
  it("returns a custom range when period is custom and dates provided", () => {
    const range = getDateRange("custom", {
      startDate: "2025-03-01",
      endDate: "2025-03-31",
    });
    assert.strictEqual(range.startDate, "2025-03-01");
    assert.strictEqual(range.endDate, "2025-03-31");
  });

  it("falls back to month when custom but dates missing", () => {
    const range = getDateRange("custom");
    // Should fallback to month-based default (endDate = today)
    assert.ok(range.startDate.match(/^\d{4}-\d{2}-\d{2}$/));
    assert.ok(range.endDate.match(/^\d{4}-\d{2}-\d{2}$/));
    assert.ok(range.startDate < range.endDate);
  });

  // Verify each named period produces sensible date ranges
  const periods: Period[] = [
    "week",
    "weekly",
    "month",
    "monthly",
    "quarter",
    "quarterly",
    "year",
    "yearly",
  ];

  for (const period of periods) {
    it(`"${period}" produces a valid date range`, () => {
      const range = getDateRange(period);
      // Both dates should be YYYY-MM-DD
      assert.match(range.startDate, /^\d{4}-\d{2}-\d{2}$/);
      assert.match(range.endDate, /^\d{4}-\d{2}-\d{2}$/);
      // Start must be before end
      assert.ok(
        range.startDate <= range.endDate,
        `startDate (${range.startDate}) should be <= endDate (${range.endDate})`,
      );
    });
  }

  it('"week"/"weekly" span is roughly 7 days', () => {
    const range = getDateRange("week");
    const start = new Date(range.startDate);
    const end = new Date(range.endDate);
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    assert.ok(days >= 6 && days <= 8, `Expected ~7 days, got ${days}`);
  });

  it('"year"/"yearly" span is roughly 365 days', () => {
    const range = getDateRange("year");
    const start = new Date(range.startDate);
    const end = new Date(range.endDate);
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    assert.ok(
      days >= 364 && days <= 367,
      `Expected ~365 days, got ${days}`,
    );
  });

  it('"quarter"/"quarterly" span is roughly 90 days', () => {
    const range = getDateRange("quarter");
    const start = new Date(range.startDate);
    const end = new Date(range.endDate);
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    assert.ok(
      days >= 89 && days <= 93,
      `Expected ~90 days, got ${days}`,
    );
  });

  it("covers exactly the days its label names, counting both ends", () => {
    assert.deepStrictEqual(getDateRange("week", undefined, "2026-03-10"), {
      startDate: "2026-03-04",
      endDate: "2026-03-10",
    });
    for (const endDate of ["2026-01-31", "2026-03-01", "2026-03-31", "2028-03-01"]) {
      assert.strictEqual(countDays(getDateRange("weekly", undefined, endDate)), 7, endDate);
      assert.strictEqual(countDays(getDateRange("monthly", undefined, endDate)), 30, endDate);
    }
    assert.deepStrictEqual(getDateRange("quarter", undefined, "2026-05-31"), {
      startDate: "2026-03-01",
      endDate: "2026-05-31",
    });
    assert.deepStrictEqual(getDateRange("year", undefined, "2026-12-24"), {
      startDate: "2025-12-25",
      endDate: "2026-12-24",
    });
  });

  it("endDate is today for named periods", () => {
    const today = new Date().toISOString().split("T")[0];
    for (const period of ["week", "month", "year"] as Period[]) {
      const range = getDateRange(period);
      assert.strictEqual(range.endDate, today, `${period} endDate`);
    }
  });
});

describe("completedMonths", () => {
  it("covers whole calendar months before the current one, whatever today is", () => {
    for (const today of ["2026-03-01", "2026-03-30", "2026-03-31"]) {
      assert.deepStrictEqual(completedMonths(today, 1), {
        startDate: "2026-02-01",
        endDate: "2026-02-28",
      });
    }
    assert.deepStrictEqual(completedMonths("2026-02-15", 3), {
      startDate: "2025-11-01",
      endDate: "2026-01-31",
    });
  });
});

describe("getPreviousDateRange", () => {
  it("returns the immediately preceding range with the same duration", () => {
    assert.deepStrictEqual(
      getPreviousDateRange({ startDate: "2026-03-10", endDate: "2026-03-16" }),
      { startDate: "2026-03-03", endDate: "2026-03-09" },
    );
  });

  it("handles single-day ranges", () => {
    assert.deepStrictEqual(
      getPreviousDateRange({ startDate: "2026-03-10", endDate: "2026-03-10" }),
      { startDate: "2026-03-09", endDate: "2026-03-09" },
    );
  });
});

describe("getComparisonDateRange", () => {
  it("uses the immediately preceding range by default", () => {
    assert.deepStrictEqual(
      getComparisonDateRange(
        { startDate: "2026-03-10", endDate: "2026-03-16" },
        "previous-period",
      ),
      { startDate: "2026-03-03", endDate: "2026-03-09" },
    );
  });

  it("aligns a range to the same dates in the previous year", () => {
    assert.deepStrictEqual(
      getComparisonDateRange(
        { startDate: "2026-03-10", endDate: "2026-03-16" },
        "previous-year",
      ),
      { startDate: "2025-03-10", endDate: "2025-03-16" },
    );
  });

  it("clamps leap day to the last day of February", () => {
    assert.deepStrictEqual(
      getComparisonDateRange(
        { startDate: "2024-02-29", endDate: "2024-02-29" },
        "previous-year",
      ),
      { startDate: "2023-02-28", endDate: "2023-02-28" },
    );
  });
});

describe("workspace reporting years", () => {
  it("defaults to December and starts over on the viewer's first day of January", () => {
    assert.deepEqual(getDateRange("this-year", undefined, "2027-12-31"), {
      startDate: "2027-01-01", endDate: "2027-12-31",
    });
    assert.deepEqual(getDateRange("this-year", undefined, "2028-01-01"), {
      startDate: "2028-01-01", endDate: "2028-01-01",
    });
    assert.deepEqual(getDateRange("last-year", undefined, "2028-01-01"), {
      startDate: "2027-01-01", endDate: "2027-12-31",
    });
  });

  for (const mode of ["previous-period", "previous-year"] as const) {
    it(`compares whole years across leap days with ${mode}`, () => {
      const leap = { startDate: "2027-03-01", endDate: "2028-02-29" };
      const next = getDateRange("last-year", undefined, "2029-03-01", 2);
      assert.deepEqual(next, { startDate: "2028-03-01", endDate: "2029-02-28" });
      assert.deepEqual(getComparisonDateRange(next, mode, "last-year"), leap);
      const complete = getDateRange("this-year", undefined, "2029-02-28", 2);
      assert.deepEqual(getComparisonDateRange(complete, mode, "this-year"), leap);
      const partial = getDateRange("this-year", undefined, "2029-02-27", 2);
      assert.deepEqual(getComparisonDateRange(partial, mode, "this-year"), {
        startDate: "2027-03-01", endDate: "2028-02-27",
      });
      assert.deepEqual(getDateRange("last-year", undefined, "2029-02-28", 2), leap);
      assert.deepEqual(getComparisonDateRange(leap, mode, "last-year"), {
        startDate: "2026-03-01", endDate: "2027-02-28",
      });
    });

    it(`compares the same dates so far with ${mode}`, () => {
      for (const [today, endDate] of [
        ["2027-03-01", "2026-03-01"],
        ["2027-11-05", "2026-11-05"],
        ["2028-02-29", "2027-02-28"],
      ]) {
        const range = getDateRange("this-year", undefined, today, 2);
        assert.deepEqual(range, { startDate: "2027-03-01", endDate: today });
        assert.deepEqual(getComparisonDateRange(range, mode, "this-year"), {
          startDate: "2026-03-01", endDate,
        });
      }
    });
  }
});
