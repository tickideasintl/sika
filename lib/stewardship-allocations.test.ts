import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allocationPlanInputSchema, calculateAllocations, CHRISTIAN_STEWARDSHIP_PRESET,
  fromMinorUnits, getIncomeBasisMinor, isEligibleIncome, toMinorUnits, validateRates,
} from "./stewardship-allocations";

test("uses explicit decimal rounding in both directions", () => {
  assert.equal(toMinorUnits("1.005"), 101);
  assert.equal(toMinorUnits("-1.005"), -101);
  assert.equal(toMinorUnits("1.00499"), 100);
  assert.equal(toMinorUnits("99999999.99"), 9_999_999_999);
  assert.equal(fromMinorUnits(101), 1.01);
  assert.throws(() => toMinorUnits("not money"), /Invalid monetary amount/);
  assert.throws(() => toMinorUnits("999999999999999999"), /too large/);
  assert.throws(() => fromMinorUnits(0.5), /Invalid minor-unit/);
});

test("suggests customizable rates without losing any minor units", () => {
  const { buckets } = CHRISTIAN_STEWARDSHIP_PRESET;
  const result = calculateAllocations(100_001, buckets);
  assert.deepEqual(result.amounts.map((row) => row.amountMinor), [10_000, 5_000, 15_000, 15_000, 15_000, 40_001]);
  assert.equal(result.unallocatedMinor, 0);
  const custom = [{ key: "tithe", basisPoints: 900 }, { key: "savings", basisPoints: 1000 }];
  const partial = calculateAllocations(103, custom, "tithe");
  assert.deepEqual(partial.amounts.map((row) => row.amountMinor), [10, 10]);
  assert.equal(partial.unallocatedMinor, 83);
  assert.equal(partial.unallocatedBasisPoints, 8100);
  assert.deepEqual(calculateAllocations(0, custom).amounts.map((row) => row.amountMinor), [0, 0]);
  const large = calculateAllocations(Number.MAX_SAFE_INTEGER, buckets);
  assert.equal(large.amounts.reduce((sum, row) => sum + row.amountMinor, 0), Number.MAX_SAFE_INTEGER);
});

test("rejects malformed, empty and over-allocated plans", () => {
  const buckets = [{ key: "tithe", name: "Tithe", basisPoints: 101 }, { key: "giving", name: "Giving", basisPoints: 9900 }];
  const result = allocationPlanInputSchema.safeParse({ name: "Custom", effectiveDate: "2026-01-01", buckets });
  assert.equal(result.success, false);
  assert.match(result.error?.issues[0].message ?? "", /at most 100%/);
  assert.throws(() => validateRates([]), /at least one bucket/);
  assert.throws(() => validateRates([buckets[0], buckets[0]]), /unique/);
  assert.throws(() => validateRates([buckets[0]], "missing"), /rounding bucket/);
  assert.throws(() => validateRates([{ ...buckets[0], basisPoints: 0 }]), /greater than 0%/);
  assert.throws(() => calculateAllocations(-1, [buckets[0]]), /non-negative/);
});

test("previews but never funds pending income, excludes non-income and identifies explicit gross", () => {
  const income = { type: "income", status: "cleared", category: "Salary", amount: "100.50" };
  const plan = { eligibleCategories: [], includeReimbursements: false, incomeBasis: "net" } as const;
  const net = { ...plan, eligibleCategories: [" salary "] };
  assert.equal(isEligibleIncome(income, net), true);
  assert.equal(isEligibleIncome({ ...income, category: "Freelance" }, net), false);
  assert.equal(isEligibleIncome({ ...income, status: "pending" }, net), false);
  assert.equal(isEligibleIncome({ ...income, status: "pending" }, net, true), true);
  assert.equal(isEligibleIncome({ ...income, status: "reconciled" }, net), true);
  assert.equal(isEligibleIncome({ ...income, type: "giving" }, net), false);
  assert.equal(isEligibleIncome({ ...income, category: "Bank Transfer" }, { ...net, eligibleCategories: [] }), false);
  assert.equal(isEligibleIncome({ ...income, tags: ["Reimbursement"] }, net), false);
  assert.equal(isEligibleIncome({ ...income, tags: ["Reimbursement"] }, { ...net, includeReimbursements: true }), true);
  assert.equal(getIncomeBasisMinor(income, net), 10_050);
  assert.equal(getIncomeBasisMinor(income, { ...net, incomeBasis: "gross" }), null);
  assert.equal(getIncomeBasisMinor({ ...income, grossIncomeAmount: "150.01" }, { ...net, incomeBasis: "gross" }), 15_001);
});
