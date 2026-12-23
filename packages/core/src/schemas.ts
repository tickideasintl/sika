import { z } from "zod";
import { DEFAULT_CURRENCY } from "./money";

export const transactionTypeSchema = z.enum(["expense", "giving", "income"]);
export const transactionStatusSchema = z.enum(["pending", "cleared", "reconciled"]);
export const accountClassSchema = z.enum(["asset", "liability"]);
export const currencySchema = z
  .string()
  .trim()
  .regex(/^[A-Z]{3}$/, "currency must be a 3-letter ISO code");

export const workspaceInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  currency: currencySchema.default(DEFAULT_CURRENCY),
});

export const accountInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  accountClass: accountClassSchema,
  openingBalanceMinor: z.number().int().nonnegative(),
});

export const transactionInputSchema = z.object({
  accountId: z.string().min(1),
  type: transactionTypeSchema,
  status: transactionStatusSchema.default("cleared"),
  amountMinor: z.number().int().positive(),
  date: z.iso.date(),
  category: z.string().trim().min(1).max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
});

export type AccountClass = z.infer<typeof accountClassSchema>;
export type TransactionType = z.infer<typeof transactionTypeSchema>;
export type TransactionStatus = z.infer<typeof transactionStatusSchema>;
export type AccountInput = z.input<typeof accountInputSchema>;
export type TransactionInput = z.input<typeof transactionInputSchema>;
export type WorkspaceInput = z.input<typeof workspaceInputSchema>;
