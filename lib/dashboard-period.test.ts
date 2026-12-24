import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  budgetApiPeriod,
  budgetBandTitle,
  budgetRegisterHref,
  currentBudgetsPath,
  parseDashboardPeriod,
  registerHref,
} from "./dashboard-period";

describe("parseDashboardPeriod", () => {
  it("defaults unknown values to month", () => {
    assert.equal(parseDashboardPeriod(null), "month");
    assert.equal(parseDashboardPeriod("nope"), "month");
    assert.equal(parseDashboardPeriod("year"), "year");
  });
});

describe("budgetApiPeriod", () => {
  it("maps trailing windows onto budget grains", () => {
    assert.equal(budgetApiPeriod("week"), "monthly");
    assert.equal(budgetApiPeriod("month"), "monthly");
    assert.equal(budgetApiPeriod("quarter"), "quarterly");
    assert.equal(budgetApiPeriod("year"), "yearly");
  });
});

describe("currentBudgetsPath", () => {
  it("asks for budgets covering the viewer's own date", () => {
    assert.equal(
      currentBudgetsPath("month", new Date(2026, 11, 1, 0, 30)),
      "/api/budgets?period=monthly&date=2026-12-01",
    );
    assert.equal(
      currentBudgetsPath("year", new Date(2026, 11, 31, 23, 30)),
      "/api/budgets?period=yearly&date=2026-12-31",
    );
  });
});

describe("budgetBandTitle", () => {
  it("does not say this month for a year-long window", () => {
    assert.equal(budgetBandTitle("year", "budgets"), "Budgets this year");
    assert.equal(budgetBandTitle("year", "income"), "Projected income this year");
    assert.equal(budgetBandTitle("month", "budgets"), "Budgets this month");
  });
});

describe("registerHref", () => {
  it("deep-links type and category onto the register", () => {
    assert.equal(
      registerHref({ type: "expense", category: "Food & Dining" }),
      "/dashboard/transactions?type=expense&category=Food+%26+Dining",
    );
  });
});

describe("budgetRegisterHref", () => {
  it("opens the budget's own dates, not the dashboard's trailing window", () => {
    assert.equal(
      budgetRegisterHref({
        type: "expense",
        category: "Food & Dining",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
      }),
      "/dashboard/transactions?type=expense&category=Food+%26+Dining&startDate=2026-12-01&endDate=2026-12-31",
    );
    assert.equal(
      budgetRegisterHref({
        type: "income",
        category: "Salary",
        start_date: "2026-01-01",
        end_date: "2026-12-31",
      }),
      "/dashboard/transactions?type=income&category=Salary&startDate=2026-01-01&endDate=2026-12-31",
    );
  });
});
