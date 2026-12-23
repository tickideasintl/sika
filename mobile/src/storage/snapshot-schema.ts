import {
  accountInputSchema,
  allocationPlanInputSchema,
  bucketInputSchema,
  transactionInputSchema,
  workspaceInputSchema,
} from "@sika/core";
import { z } from "zod";

const id = z.string().min(1);
const createdAt = z.iso.datetime();
const workspaceId = id;
const positiveMinor = z.number().int().positive();

export const localTransactionInputSchema = transactionInputSchema.extend({
  grossIncomeAmountMinor: positiveMinor.nullish(),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  fulfillBucketId: id.nullish(),
});

export const workspaceBackupSnapshotSchema = z.object({
  version: z.literal(1),
  workspace: workspaceInputSchema.required().extend({ id, createdAt }),
  accounts: z.array(accountInputSchema.extend({ id, workspaceId, createdAt })),
  transactions: z.array(localTransactionInputSchema.omit({ fulfillBucketId: true }).extend({
    id,
    workspaceId,
    createdAt,
    status: transactionInputSchema.shape.status.unwrap(),
    category: transactionInputSchema.shape.category.unwrap().nullable(),
    notes: transactionInputSchema.shape.notes.unwrap().nullable(),
    grossIncomeAmountMinor: positiveMinor.nullable(),
    tags: localTransactionInputSchema.shape.tags.unwrap(),
  })),
  allocationPlans: z.array(z.object(allocationPlanInputSchema.shape).omit({ buckets: true }).extend({
    id, workspaceId, createdAt,
  })),
  allocationBuckets: z.array(bucketInputSchema.safeExtend({
    id, workspaceId, planId: id, sortOrder: z.number().int().nonnegative(),
  })),
  incomeAllocations: z.array(z.object({
    workspaceId, transactionId: id, bucketId: id, amountMinor: positiveMinor,
  })),
  reserveFulfillments: z.array(z.object({
    id, workspaceId, transactionId: id, bucketId: id, amountMinor: positiveMinor, note: z.string().max(2000).nullable(),
  })),
}).superRefine((snapshot, ctx) => {
  for (const key of [
    "accounts", "transactions", "allocationPlans", "allocationBuckets", "incomeAllocations", "reserveFulfillments",
  ] as const) {
    if (snapshot[key].some(({ workspaceId }) => workspaceId !== snapshot.workspace.id)) {
      ctx.addIssue({ code: "custom", path: [key], message: "Records must belong to the backed-up workspace" });
    }
  }
});
