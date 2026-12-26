import { z } from "zod";
import { toMinorUnits } from "./money";
import { countsAs } from "./refunds";
import type { TransactionType } from "./schemas";
import { splitPayment } from "./vat";

export const TOTAL_BASIS_POINTS = 10_000;
export const CHRISTIAN_STEWARDSHIP_PRESET = {
  name: "Christian stewardship",
  presetKey: "christian_stewardship",
  buckets: [
    { key: "tithe", name: "Tithe", basisPoints: 1000, isTithe: true, isGivingReserve: true },
    { key: "giving", name: "Giving", basisPoints: 500, isGivingReserve: true },
    { key: "savings", name: "Savings", basisPoints: 1500 },
    { key: "utilities", name: "Utilities", basisPoints: 1500 },
    { key: "groceries", name: "Groceries", basisPoints: 1500 },
    { key: "expenses", name: "Expenses", basisPoints: 4000 },
  ],
} as const;

export interface BucketRate {
  key: string;
  basisPoints: number;
}

export function validateRates(buckets: readonly BucketRate[], roundingBucketKey?: string | null) {
  if (buckets.length === 0) throw new RangeError("Add at least one bucket");
  const keys = new Set(buckets.map((bucket) => bucket.key));
  if (keys.size !== buckets.length) throw new RangeError("Bucket keys must be unique");
  if (roundingBucketKey && !keys.has(roundingBucketKey)) {
    throw new RangeError("Choose a rounding bucket in this plan");
  }
  let total = 0;
  for (const { basisPoints } of buckets) {
    if (!Number.isInteger(basisPoints) || basisPoints <= 0 || basisPoints > TOTAL_BASIS_POINTS) {
      throw new RangeError("Each bucket must be greater than 0% and at most 100%");
    }
    total += basisPoints;
  }
  if (total > TOTAL_BASIS_POINTS) throw new RangeError("Bucket percentages must total at most 100%");
  return TOTAL_BASIS_POINTS - total;
}

export const bucketInputSchema = z.object({
  key: z.string().trim().regex(/^[a-z0-9_-]+$/).max(80),
  name: z.string().trim().min(1).max(100),
  basisPoints: z.number().int().min(1).max(TOTAL_BASIS_POINTS),
  isTithe: z.boolean().default(false),
  isGivingReserve: z.boolean().default(false),
  linkedBudgetId: z.string().min(1).nullish(),
  linkedGoalId: z.string().min(1).nullish(),
  linkedGivingRecipientId: z.string().min(1).nullish(),
  linkedGivingDesignationId: z.string().min(1).nullish(),
}).refine((bucket) => !bucket.linkedGivingDesignationId || !!bucket.linkedGivingRecipientId, {
  message: "Choose a recipient for the linked giving fund",
});

export const allocationPlanInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  presetKey: z.literal(CHRISTIAN_STEWARDSHIP_PRESET.presetKey).nullish(),
  effectiveDate: z.iso.date(),
  incomeBasis: z.enum(["net", "gross"]).default("net"),
  eligibleCategories: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  includeReimbursements: z.boolean().default(false),
  roundingBucketKey: z.string().nullish(),
  isActive: z.boolean().default(true),
  notes: z.string().trim().max(2000).nullish(),
  buckets: z.array(bucketInputSchema).min(1).max(30),
}).superRefine((plan, ctx) => {
  try {
    validateRates(plan.buckets, plan.roundingBucketKey);
  } catch (error) {
    ctx.addIssue({ code: "custom", path: ["buckets"], message: (error as Error).message });
  }
});

export const reserveFulfillmentInputSchema = z.object({
  bucketId: z.string().min(1),
  amountMinor: z.number().int().positive().max(9_999_999_999).optional(),
  transactionId: z.string().min(1).optional(),
  date: z.iso.date().optional(),
  accountId: z.string().min(1).nullish(),
  note: z.string().trim().max(2000).nullish(),
}).refine((input) => !!input.transactionId || (!!input.date && !!input.amountMinor), {
  message: "Select an existing gift or provide an amount and date",
});

export function calculateAllocations(
  incomeMinor: number,
  buckets: readonly BucketRate[],
  roundingBucketKey?: string | null,
) {
  if (!Number.isSafeInteger(incomeMinor) || incomeMinor < 0) {
    throw new RangeError("Income must be a non-negative minor-unit amount");
  }
  const unallocatedBasisPoints = validateRates(buckets, roundingBucketKey);
  const portion = (basisPoints: number) =>
    Number(BigInt(incomeMinor) * BigInt(basisPoints) / BigInt(TOTAL_BASIS_POINTS));
  const unallocatedMinor = portion(unallocatedBasisPoints);
  const amounts = buckets.map(({ key, basisPoints }) => ({
    key, basisPoints, amountMinor: portion(basisPoints),
  }));
  const rounding = roundingBucketKey
    ? amounts.find(({ key }) => key === roundingBucketKey)!
    : amounts[amounts.length - 1];
  rounding.amountMinor += incomeMinor - unallocatedMinor
    - amounts.reduce((sum, bucket) => sum + bucket.amountMinor, 0);
  return { amounts, unallocatedBasisPoints, unallocatedMinor };
}

export interface IncomeCandidate {
  type: string;
  status: string;
  category: string | null;
  tags?: string[];
  amount: string | number;
  grossIncomeAmount?: string | number | null;
  /** The VAT inside the amount, which is never set aside from. */
  vatAmount?: string | number | null;
  /** Money back from HMRC, which is not income on any basis. */
  vatSettlement?: boolean;
  /** Someone marked it as a refund, so money in is not income and money out lowers it. */
  isRefund?: boolean;
}

export interface Eligibility {
  eligibleCategories: string[];
  includeReimbursements: boolean;
  incomeBasis: "net" | "gross";
}

export function isEligibleIncome(income: IncomeCandidate, plan: Eligibility, preview = false) {
  if (countsAs({ ...income, type: income.type as TransactionType }) !== "income" || (!preview && !["cleared", "reconciled"].includes(income.status))) {
    return false;
  }
  if (income.vatSettlement) return false;
  const category = income.category?.trim().toLowerCase() ?? "";
  const classification = [category, ...(income.tags ?? []).map((tag) => tag.trim().toLowerCase())];
  if (classification.some((value) => /\btransfers?\b/.test(value))) return false;
  // The word in a category is a guess at money back. A mark already says which way it went.
  if (!income.isRefund && !plan.includeReimbursements && classification.some(
    (value) => /\b(?:refunds?|reimbursements?|reimbursed)\b/.test(value),
  )) return false;
  return !plan.eligibleCategories.length || plan.eligibleCategories.some(
    (eligible) => eligible.trim().toLowerCase() === category,
  );
}

/** The income to set aside from, or null when a gross plan has no gross figure. Below zero for a refund to a client. */
export function getIncomeBasisMinor(income: IncomeCandidate, plan: Eligibility) {
  // Gross is what was earned before deductions, and a refund has none.
  if (income.isRefund) return -splitPayment(income.amount, income.vatAmount).net;
  if (plan.incomeBasis === "net") return splitPayment(income.amount, income.vatAmount).net;
  return income.grossIncomeAmount == null ? null : toMinorUnits(income.grossIncomeAmount);
}
