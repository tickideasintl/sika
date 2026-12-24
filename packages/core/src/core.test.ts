import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountClassSchema,
  accountInputSchema,
  allocationPlanInputSchema,
  calculateAccountBalance,
  calculateAccountBalanceMinor,
  calculateAllocations,
  calculateNetPositionMinor,
  CHRISTIAN_STEWARDSHIP_PRESET,
  DEFAULT_CURRENCY,
  formatMinorUnits,
  fromMinorUnits,
  getIncomeBasisMinor,
  isEligibleIncome,
  reserveFulfillmentInputSchema,
  SUPPORTED_CURRENCIES,
  toMinorUnits,
  TOTAL_BASIS_POINTS,
  transactionInputSchema,
  transactionStatusSchema,
  transactionTypeSchema,
  validateRates,
  workspaceInputSchema,
} from "./index";

describe("money", () => {
  it("rounds decimal values in minor units without floating-point arithmetic", () => {
    assert.equal(toMinorUnits("100.01"), 10_001);
    assert.equal(toMinorUnits(1.005), 101);
    assert.equal(toMinorUnits("-1.005"), -101);
    assert.equal(toMinorUnits("+0.004"), 0);
    assert.equal(toMinorUnits("90071992547409.91"), Number.MAX_SAFE_INTEGER);
    assert.equal(fromMinorUnits(-101), -1.01);
  });

  it("rejects empty, invalid, and unsafe amounts", () => {
    for (const value of ["", "1,000", Infinity]) {
      assert.throws(() => toMinorUnits(value), /Invalid monetary amount/);
    }
    assert.throws(() => toMinorUnits("90071992547409.92"), /too large/);
    assert.throws(() => fromMinorUnits(0.5), /Invalid minor-unit/);
    assert.throws(() => fromMinorUnits(Number.MAX_SAFE_INTEGER + 1), /Invalid minor-unit/);
  });

  it("formats the two-decimal ledger amount in the requested currency and locale", () => {
    assert.ok(SUPPORTED_CURRENCIES.some(({ code }) => code === DEFAULT_CURRENCY));
    assert.equal(formatMinorUnits(0, DEFAULT_CURRENCY), "£0.00");
    assert.equal(formatMinorUnits(123_456, "GBP"), "£1,234.56");
    assert.equal(formatMinorUnits(-105, "USD", "en-US"), "-$1.05");
    assert.equal(formatMinorUnits(-5, "USD", "en-US"), "-$0.05");
    assert.equal(formatMinorUnits(120, "JPY", "ja-JP"), "￥1.20");
    assert.equal(formatMinorUnits(Number.MAX_SAFE_INTEGER, "GBP"), "£90,071,992,547,409.91");
    assert.throws(() => formatMinorUnits(NaN, "GBP"), /Invalid minor-unit/);
  });

  it("falls back to exact decimal text when Intl cannot format the currency or locale", () => {
    assert.equal(formatMinorUnits(-5, "invalid"), "invalid -0.05");
    assert.equal(formatMinorUnits(Number.MAX_SAFE_INTEGER, "GBP", "not_a_locale"), "GBP 90071992547409.91");
  });

  it("formats on runtimes without formatToParts and falls back without NumberFormat", (t) => {
    const original = Object.getOwnPropertyDescriptor(Intl, "NumberFormat")!;
    const NumberFormat = Intl.NumberFormat;
    t.after(() => Object.defineProperty(Intl, "NumberFormat", original));
    Object.defineProperty(Intl, "NumberFormat", { value: function (locale: string, options: Intl.NumberFormatOptions) {
      return { format: new NumberFormat(locale, options).format };
    } });
    assert.equal(formatMinorUnits(-105, "GBP"), "-£1.05");
    Object.defineProperty(Intl, "NumberFormat", { value: undefined });
    assert.equal(formatMinorUnits(-105, "GBP"), "GBP -1.05");
  });
});

describe("account balances and net position", () => {
  it("uses opposite movement signs for assets and liabilities", () => {
    assert.equal(calculateAccountBalance(50.5, "asset", -0.25), 50.25);
    assert.equal(calculateAccountBalanceMinor(5_000, "asset", 500), 5_500);
    assert.equal(calculateAccountBalanceMinor(5_000, "asset", -500), 4_500);
    assert.equal(calculateAccountBalanceMinor(5_000, "liability", -500), 5_500);
    assert.equal(calculateAccountBalanceMinor(5_000, "liability", 500), 4_500);
    assert.equal(calculateAccountBalanceMinor(0, "asset", 0), 0);
  });

  it("subtracts total liabilities from total assets, with zero for no accounts", () => {
    assert.equal(calculateNetPositionMinor([]), 0);
    assert.equal(calculateNetPositionMinor([
      { accountClass: "asset", balanceMinor: 5_000 },
      { accountClass: "asset", balanceMinor: -500 },
      { accountClass: "liability", balanceMinor: 6_000 },
    ]), -1_500);
    assert.equal(calculateNetPositionMinor([
      { accountClass: "asset", balanceMinor: Number.MAX_SAFE_INTEGER },
      { accountClass: "asset", balanceMinor: 2 },
      { accountClass: "liability", balanceMinor: Number.MAX_SAFE_INTEGER },
    ]), 2);
  });

  it("rejects fractional minor units and unsafe totals", () => {
    assert.throws(() => calculateAccountBalanceMinor(1.5, "asset", 2), /Invalid minor-unit/);
    assert.throws(() => calculateAccountBalanceMinor(Number.MAX_SAFE_INTEGER, "asset", 1), /too large/);
    assert.throws(() => calculateNetPositionMinor([{ accountClass: "asset", balanceMinor: 1.5 }]), /Invalid minor-unit/);
    assert.throws(() => calculateNetPositionMinor([
      { accountClass: "asset", balanceMinor: Number.MAX_SAFE_INTEGER },
      { accountClass: "asset", balanceMinor: 1 },
    ]), /too large/);
  });
});

describe("stewardship", () => {
  const { buckets } = CHRISTIAN_STEWARDSHIP_PRESET;

  it("allocates the full preset with 10% tithe and 5% giving", () => {
    assert.equal(buckets.reduce((sum, bucket) => sum + bucket.basisPoints, 0), TOTAL_BASIS_POINTS);
    assert.deepEqual(calculateAllocations(10_000, buckets), {
      amounts: buckets.map(({ key, basisPoints }) => ({ key, basisPoints, amountMinor: basisPoints })),
      unallocatedBasisPoints: 0,
      unallocatedMinor: 0,
    });
    assert.deepEqual(buckets.filter((bucket) => "isGivingReserve" in bucket).map(({ key, basisPoints }) => [key, basisPoints]), [
      ["tithe", 1000],
      ["giving", 500],
    ]);
  });

  it("preserves the total by putting rounding residue in the chosen or final bucket", () => {
    const rates = [{ key: "first", basisPoints: 3333 }, { key: "last", basisPoints: 3333 }];
    assert.deepEqual(calculateAllocations(100, rates, "first"), {
      amounts: [
        { key: "first", basisPoints: 3333, amountMinor: 34 },
        { key: "last", basisPoints: 3333, amountMinor: 33 },
      ],
      unallocatedBasisPoints: 3334,
      unallocatedMinor: 33,
    });
    assert.deepEqual(calculateAllocations(100, rates).amounts.map(({ amountMinor }) => amountMinor), [33, 34]);
    assert.ok(calculateAllocations(0, buckets).amounts.every(({ amountMinor }) => amountMinor === 0));
    assert.throws(() => calculateAllocations(-1, buckets), /non-negative/);
    assert.throws(() => validateRates([]), /Add at least one bucket/);
    assert.throws(() => validateRates([rates[0], rates[0]]), /unique/);
    assert.throws(() => validateRates(rates, "missing"), /Choose a rounding bucket/);
    assert.throws(() => validateRates([...rates, { key: "excess", basisPoints: 5000 }]), /total at most 100%/);
  });

  it("filters income by status, classification and category and chooses the plan's basis", () => {
    const income = { type: "income", status: "cleared", category: " Salary ", amount: "12.34", grossIncomeAmount: "15" };
    const plan = { eligibleCategories: ["salary"], includeReimbursements: false, incomeBasis: "net" } as const;
    const eligibility = { ...plan, eligibleCategories: [...plan.eligibleCategories] };
    assert.equal(isEligibleIncome(income, eligibility), true);
    assert.equal(isEligibleIncome({ ...income, status: "reconciled" }, eligibility), true);
    assert.equal(isEligibleIncome({ ...income, status: "pending" }, eligibility), false);
    assert.equal(isEligibleIncome({ ...income, status: "pending" }, eligibility, true), true);
    assert.equal(isEligibleIncome({ ...income, type: "expense" }, eligibility), false);
    assert.equal(isEligibleIncome({ ...income, tags: ["Transfers"] }, eligibility), false);
    assert.equal(isEligibleIncome({ ...income, tags: ["Expense refund"] }, eligibility), false);
    assert.equal(isEligibleIncome({ ...income, tags: ["Reimbursed"] }, { ...eligibility, includeReimbursements: true }), true);
    assert.equal(isEligibleIncome({ ...income, category: null }, eligibility), false);
    assert.equal(isEligibleIncome({ ...income, category: null }, { ...eligibility, eligibleCategories: [] }), true);
    assert.equal(getIncomeBasisMinor(income, eligibility), 1234);
    assert.equal(getIncomeBasisMinor(income, { ...eligibility, incomeBasis: "gross" }), 1500);
    assert.equal(getIncomeBasisMinor({ ...income, grossIncomeAmount: null }, { ...eligibility, incomeBasis: "gross" }), null);
    assert.equal(getIncomeBasisMinor({ ...income, vatAmount: "2.04" }, eligibility), 1030);
    assert.equal(getIncomeBasisMinor({ ...income, vatAmount: "2.04" }, { ...eligibility, incomeBasis: "gross" }), 1500);
    assert.equal(isEligibleIncome({ ...income, vatSettlement: true }, eligibility, true), false);
  });
});

describe("shared input schemas", () => {
  it("parses workspace, account, and transaction input with trimmed fields and defaults", () => {
    assert.deepEqual(workspaceInputSchema.parse({ name: " Personal " }), { name: "Personal", currency: "GBP" });
    assert.deepEqual(accountInputSchema.parse({ name: " Card ", accountClass: "liability", openingBalanceMinor: 0 }), {
      name: "Card", accountClass: "liability", openingBalanceMinor: 0,
    });
    const transaction = { type: "giving", accountId: "account", amountMinor: 10, date: "2024-02-29" };
    assert.deepEqual(transactionInputSchema.parse(transaction), { ...transaction, status: "cleared" });
    assert.equal(transactionInputSchema.parse({ ...transaction, category: " Church " }).category, "Church");
  });

  it("rejects empty input, invalid enums, dates, currencies and amounts", () => {
    for (const schema of [workspaceInputSchema, accountInputSchema, transactionInputSchema]) {
      assert.equal(schema.safeParse({}).success, false);
    }
    assert.equal(workspaceInputSchema.safeParse({ name: " ", currency: "GBP" }).success, false);
    assert.equal(workspaceInputSchema.safeParse({ name: "Personal", currency: "gbp" }).success, false);
    assert.equal(accountInputSchema.safeParse({ name: "Card", accountClass: "liability", openingBalanceMinor: -1 }).success, false);
    assert.equal(accountClassSchema.safeParse("equity").success, false);
    assert.equal(transactionTypeSchema.safeParse("transfer").success, false);
    assert.equal(transactionStatusSchema.safeParse("draft").success, false);
    const transaction = { type: "income", accountId: "account", amountMinor: 10, date: "2024-02-29" };
    for (const override of [{ amountMinor: 0 }, { amountMinor: 1.5 }, { date: "2025-02-29" }, { accountId: "" }]) {
      assert.equal(transactionInputSchema.safeParse({ ...transaction, ...override }).success, false);
    }
  });

  it("validates plan bucket rates and requires an existing gift or a dated amount", () => {
    const plan = { ...CHRISTIAN_STEWARDSHIP_PRESET, effectiveDate: "2025-01-01" };
    assert.equal(allocationPlanInputSchema.parse(plan).incomeBasis, "net");
    assert.equal(allocationPlanInputSchema.safeParse({ ...plan, buckets: [] }).success, false);
    assert.equal(allocationPlanInputSchema.safeParse({ ...plan, roundingBucketKey: "missing" }).success, false);
    assert.equal(reserveFulfillmentInputSchema.safeParse({ bucketId: "tithe", transactionId: "gift" }).success, true);
    assert.equal(reserveFulfillmentInputSchema.safeParse({ bucketId: "tithe", amountMinor: 100, date: "2025-01-01" }).success, true);
    assert.equal(reserveFulfillmentInputSchema.safeParse({ bucketId: "tithe", amountMinor: 100 }).success, false);
  });
});
