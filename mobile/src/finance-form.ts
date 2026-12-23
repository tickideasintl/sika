import { allocationPlanInputSchema, calculateAllocations, isEligibleIncome, toMinorUnits } from "@sika/core";
import { z } from "zod";
import type { AllocationPlanWithBuckets, LocalTransactionInput } from "./storage/repository";

export const validDate = (date: string) => z.iso.date().safeParse(date).success;

export function parseAmount(value: string, label = "Amount", allowZero = false) {
  const decimal = value.trim();
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(decimal)) throw new Error(`${label} must be a number with up to two decimal places.`);
  const amount = toMinorUnits(decimal.replace(",", "."));
  if (!allowZero && amount === 0) throw new Error(`${label} must be greater than zero.`);
  return amount;
}

export function previewIncomeAllocation(
  plan: AllocationPlanWithBuckets,
  input: Pick<LocalTransactionInput, "type" | "date" | "category" | "grossIncomeAmountMinor" | "amountMinor">,
) {
  if (input.date < plan.effectiveDate || !isEligibleIncome({
    category: input.category ?? null, status: "cleared", type: input.type, amount: 0,
  }, plan)) return null;
  const basis = plan.incomeBasis === "gross" ? input.grossIncomeAmountMinor : input.amountMinor;
  if (basis == null) return null;
  return calculateAllocations(basis, plan.buckets, plan.roundingBucketKey);
}

export function editBucketRates(plan: AllocationPlanWithBuckets, rates: Record<string, string>, effectiveDate: string) {
  const { id, workspaceId, createdAt, ...input } = plan;
  return allocationPlanInputSchema.parse({
    ...input,
    effectiveDate,
    buckets: plan.buckets.map((bucket) => ({
      ...bucket, basisPoints: parseAmount(rates[bucket.id] ?? "", `${bucket.name} percentage`),
    })),
  });
}

export function formError(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? "Check the details and try again.";
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
