import assert from "node:assert/strict";
import { test } from "node:test";
import { CHRISTIAN_STEWARDSHIP_PRESET } from "@sika/core";
import { localDateKey } from "./date";
import { editBucketRates, formError, parseAmount, previewIncomeAllocation, validDate } from "./finance-form";
import type { AllocationPlanWithBuckets } from "./storage/repository";

const date = "2026-03-10";
const plan: AllocationPlanWithBuckets = {
  ...CHRISTIAN_STEWARDSHIP_PRESET, id: "plan", workspaceId: "workspace", effectiveDate: date, createdAt: "2026-03-10T12:00:00.000Z",
  incomeBasis: "net", eligibleCategories: [], includeReimbursements: false, isActive: true,
  buckets: CHRISTIAN_STEWARDSHIP_PRESET.buckets.map((bucket, index) => ({
    isTithe: false, isGivingReserve: false, ...bucket, id: bucket.key, sortOrder: index, planId: "plan", workspaceId: "workspace",
  })),
};

test("entry amounts accept a locale decimal separator and reject invalid or blank inputs", () => {
  assert.equal(parseAmount(" 5.03 "), 503);
  assert.equal(parseAmount("10,5"), 1050);
  assert.equal(parseAmount("0", "Opening balance", true), 0);
  assert.throws(() => parseAmount(""), /Amount must be a number/);
  assert.throws(() => parseAmount("0"), /greater than zero/);
  assert.throws(() => parseAmount("-3"), /Amount must be a number/);
  assert.throws(() => parseAmount("1.123"), /up to two decimal places/);
  assert.equal(localDateKey(new Date(2026, 2, 5, 2)), "2026-03-05");
  assert.equal(validDate("2026-02-29"), false);
  assert.equal(validDate("2024-02-29"), true);
});

test("income preview follows plan dates, eligibility and the same gross or net basis as entry", () => {
  const income = { type: "income", amountMinor: 10_000, date } as const;
  assert.equal(previewIncomeAllocation(plan, income)?.amounts[0].amountMinor, 1000);
  assert.equal(previewIncomeAllocation(plan, { ...income, type: "giving" }), null);
  assert.equal(previewIncomeAllocation(plan, { ...income, date: "2026-03-09" }), null);
  assert.equal(previewIncomeAllocation(plan, { ...income, category: "Bank transfer" }), null);
  const gross = { ...plan, incomeBasis: "gross" as const };
  assert.equal(previewIncomeAllocation(gross, income), null);
  assert.equal(previewIncomeAllocation(gross, { ...income, grossIncomeAmountMinor: 20_000 })?.amounts[0].amountMinor, 2000);
});

test("percentage editing validates a fresh plan and preserves the existing bucket definitions", () => {
  const rates = { tithe: "9.5", giving: "5", savings: "15", utilities: "15", groceries: "15", expenses: "40" };
  const next = editBucketRates(plan, rates, "2026-04-01");
  assert.equal(next.buckets[0].basisPoints, 950);
  assert.equal(next.buckets[0].isTithe, true);
  assert.equal(next.effectiveDate, "2026-04-01");
  assert.equal(plan.buckets[0].basisPoints, 1000);
  assert.throws(() => editBucketRates(plan, {}, date), /Tithe percentage/);
  assert.throws(() => editBucketRates(plan, { ...rates, tithe: "25" }, date),
    (error) => formError(error) === "Bucket percentages must total at most 100%");
});
