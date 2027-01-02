/**
 * Zod schemas for runtime validation of service-layer inputs.
 *
 * Each schema mirrors the TypeScript interface in the corresponding module
 * but adds runtime constraints (min lengths, positive amounts, date formats, etc.).
 */
import { z } from "zod";
import { INTEREST_BUCKET_TYPES, MAX_INTEREST_BUCKETS } from "@/lib/debt-interest";
import { fitsDecimals, isOriginalCurrency, originalCurrencyDecimals } from "@sika/core/foreign-payment";
import { DEFAULT_CURRENCY, isSupportedCurrency, SUPPORTED_CURRENCIES } from "@sika/core/money";
import {
  accountClassSchema as financialAccountClassSchema,
  currencySchema,
  transactionStatusSchema,
  transactionTypeSchema,
} from "@sika/core/schemas";

export { currencySchema, financialAccountClassSchema, transactionStatusSchema, transactionTypeSchema };

// ─── Shared primitives ───────────────────────────────────────────────────────

/** A currency a workspace can be given. Existing workspaces may hold another. */
export const homeCurrencySchema = z.string().trim().refine(isSupportedCurrency, {
  message: `Choose a supported currency: ${SUPPORTED_CURRENCIES.map(({ code }) => code).join(", ")}`,
});

/** Non-empty user ID (UUID or provider-issued). */
export const userIdSchema = z.string().min(1, "userId is required");

/**
 * Non-empty resource ID.
 * DB primary keys are `text`, so we accept any non-empty string
 * (UUIDs, cuid, nanoid, etc.).
 */
export const idSchema = z.string().min(1, "id is required");

/**
 * YYYY-MM-DD date string validated as a real calendar date.
 * Rejects structurally-valid but impossible dates like 2025-02-30.
 */
export const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD format")
  .refine(
    (val) => {
      const [y, m, d] = val.split("-").map(Number);
      const date = new Date(y, m - 1, d);
      return (
        date.getFullYear() === y &&
        date.getMonth() === m - 1 &&
        date.getDate() === d
      );
    },
    { message: "date is not a valid calendar date" },
  );

/**
 * Earliest and latest dates that can drive per-period arithmetic. Generous
 * enough that no real financial record is rejected.
 */
export const MIN_BOUNDED_DATE = "1900-01-01";
export const MAX_BOUNDED_DATE = "2100-12-31";

/**
 * A date a figure can accrue against.
 *
 * `dateStringSchema` proves a date is real, not that it is plausible, and an
 * unbounded date is a denial of service wherever something accrues per month
 * between two dates: `9999-12-31` is roughly 95,700 monthly periods, which is
 * ~72ms of blocked event loop per loan per request. Use this for any date the
 * server does arithmetic over, not merely stores and prints.
 */
export const boundedDateSchema = dateStringSchema.refine(
  (value) => value >= MIN_BOUNDED_DATE && value <= MAX_BOUNDED_DATE,
  { message: `date must be between ${MIN_BOUNDED_DATE} and ${MAX_BOUNDED_DATE}` },
);

/** Positive monetary amount. */
export const amountSchema = z.number().positive("amount must be positive");

export const financialAccountTypeSchema = z.enum([
  "checking",
  "savings",
  "cash",
  "credit_card",
  "loan",
  "other",
]);

// ─── Pagination primitives ────────────────────────────────────────────────────

/** `limit` for listRecent – positive integer, capped at 100. */
export const limitSchema = z
  .number()
  .int("limit must be an integer")
  .min(1, "limit must be at least 1")
  .max(100, "limit must be at most 100");

/** Zero-based page index. */
export const pageSchema = z
  .number()
  .int("page must be an integer")
  .min(0, "page must be non-negative");

/** Rows per page – positive integer, capped at 100. */
export const pageSizeSchema = z
  .number()
  .int("pageSize must be an integer")
  .min(1, "pageSize must be at least 1")
  .max(100, "pageSize must be at most 100");

// ─── Workspaces ─────────────────────────────────────────────────────────────

export const workspaceTypeSchema = z.enum(["personal", "business"]);

export const workspaceIdSchema = z.string().min(1, "workspaceId is required");
export const workspaceMemberRoleSchema = z.enum(["editor", "viewer"]);
export const workspaceInvitationCreateSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(320),
  role: workspaceMemberRoleSchema,
});

export const givingRecipientCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(120),
  notes: z.string().trim().max(1000).nullish(),
});

export const givingRecipientUpdateSchema = givingRecipientCreateSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0, { message: "At least one field is required" });

export const givingDesignationCreateSchema = z.object({
  recipientId: idSchema,
  name: z.string().trim().min(1, "name is required").max(120),
});

export const givingDesignationUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(120).optional(), isActive: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0, { message: "At least one field is required" });

export const givingCommitmentFrequencySchema = z.enum([
  "one_time",
  "monthly",
  "quarterly",
  "yearly",
]);

const givingCommitmentFields = {
  recipientId: idSchema,
  designationId: idSchema.nullish(),
  name: z.string().trim().min(1, "name is required").max(120),
  amount: amountSchema,
  frequency: givingCommitmentFrequencySchema,
  startDate: dateStringSchema,
  endDate: dateStringSchema.nullish(),
  notes: z.string().trim().max(1000).nullish(),
};

export const givingCommitmentCreateSchema = z.object(givingCommitmentFields).refine(
  (value) => !value.endDate || value.endDate >= value.startDate,
  { message: "end date must not be before start date" },
);

export const givingCommitmentUpdateSchema = z
  .object({
    designationId: givingCommitmentFields.designationId.optional(),
    name: givingCommitmentFields.name.optional(),
    amount: givingCommitmentFields.amount.optional(),
    frequency: givingCommitmentFields.frequency.optional(),
    startDate: givingCommitmentFields.startDate.optional(),
    endDate: givingCommitmentFields.endDate.optional(),
    notes: givingCommitmentFields.notes.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "At least one field is required" });

export const workspaceCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(100),
  type: workspaceTypeSchema,
  currency: homeCurrencySchema.optional().default(DEFAULT_CURRENCY),
});

export const workspaceUpdateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    type: workspaceTypeSchema.optional(),
    currency: currencySchema.optional(),
    yearEndMonth: z.number().int().min(1).max(12).optional(),
    envelopeBudgetingEnabled: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.type !== undefined ||
      data.currency !== undefined ||
      data.yearEndMonth !== undefined ||
      data.envelopeBudgetingEnabled !== undefined,
    { message: "At least one field must be provided for update" },
  );

// ─── Clients / People ────────────────────────────────────────────────────────

export const clientCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  contactEmail: z.string().trim().email("contactEmail must be a valid email").max(254).nullish(),
  notes: z.string().max(2000).nullish(),
});

export const clientUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    contactEmail: z
      .string()
      .trim()
      .email("contactEmail must be a valid email")
      .max(254)
      .nullish(),
    notes: z.string().max(2000).nullish(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.contactEmail !== undefined ||
      data.notes !== undefined ||
      data.isActive !== undefined,
    { message: "At least one field must be provided for update" },
  );

// ─── Projects ────────────────────────────────────────────────────────────────

export const projectStatusSchema = z.enum(["active", "finished", "cancelled"]);
export const projectCostGroupSchema = z.enum(["samples", "production", "shipping", "partners", "other"]);

const projectNameSchema = z.string().trim().min(1, "Enter a name").max(120, "Use a name of up to 120 characters");
const projectNotesSchema = z.string().max(2000).nullish();
const basisPointsSchema = z.number().int().min(0).max(10_000);
/** A price as typed. Per-unit prices can go below a penny. */
const projectPriceSchema = z
  .number()
  .min(0, "A price cannot be below zero")
  .max(9_999_999, "That price is too large")
  .refine((value) => fitsDecimals(value, 4), { message: "A price can have at most 4 decimal places" });
const projectCurrencySchema = z.string().refine(isOriginalCurrency, { message: "Choose a currency from the list" });
/** Home currency for one unit of the other one. */
const projectRateSchema = z
  .number()
  .positive("Enter the rate you expect")
  .max(1_000_000)
  .refine((value) => value >= 0.000_000_01, { message: "That rate is too small to use" });

const withRate = (value: { currency?: string | null; rate?: number | null }) =>
  (value.currency == null) === (value.rate == null);
const RATE_NEEDED = { message: "Enter both the currency and the rate you expect" };
const withVatRate = (value: { vatMode: string; vatRateBasisPoints?: number | null }) =>
  ["plus", "included"].includes(value.vatMode) === (value.vatRateBasisPoints != null);
const VAT_RATE_NEEDED = { message: "A price with VAT needs a VAT rate, and one without has none" };

const projectProductVat = {
  vatMode: z.enum(["none", "plus", "included"]).default("none"),
  vatRateBasisPoints: basisPointsSchema.nullish(),
};

export const projectProductSchema = z
  .object({
    name: projectNameSchema,
    quantity: z.number().int("Enter a whole number").min(1, "Enter a whole number").max(1_000_000, "That quantity is too large"),
    unitPrice: projectPriceSchema.nullish(),
    ...projectProductVat,
    /** What the supplier charges for one. */
    supplier: z
      .object({
        unitPrice: projectPriceSchema,
        currency: projectCurrencySchema.nullish(),
        rate: projectRateSchema.nullish(),
        ...projectProductVat,
      })
      .refine(withRate, RATE_NEEDED)
      .refine(withVatRate, VAT_RATE_NEEDED)
      .nullish(),
  })
  .refine(withVatRate, VAT_RATE_NEEDED)
  .refine(
    ({ quantity, unitPrice, supplier }) =>
      quantity * Math.max(unitPrice ?? 0, (supplier?.unitPrice ?? 0) * (supplier?.rate ?? 1)) < 100_000_000,
    { message: "That total is too large to record" },
  );

export const projectCreateSchema = z.object({
  name: projectNameSchema,
  clientId: idSchema.nullish(),
  notes: projectNotesSchema,
  product: projectProductSchema.nullish(),
});

export const projectUpdateSchema = z
  .object({
    name: projectNameSchema.optional(),
    clientId: idSchema.nullish(),
    status: projectStatusSchema.optional(),
    notes: projectNotesSchema,
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "At least one field must be provided for update",
  });

const projectCostFields = {
  group: projectCostGroupSchema,
  name: projectNameSchema,
  /** The whole amount, or a partner's fixed amount. */
  plannedAmount: z
    .number()
    .min(0, "An amount cannot be below zero")
    .max(99_999_999, "That amount is too large")
    .default(0),
  currency: projectCurrencySchema.nullish(),
  rate: projectRateSchema.nullish(),
  vatMode: z.enum(["none", "plus", "included", "amount"]).default("none"),
  vatRateBasisPoints: basisPointsSchema.nullish(),
  /** How much of the bill is VAT, when it is part VAT. */
  plannedVatAmount: z.number().min(0).nullish(),
  shareBasisPoints: basisPointsSchema.default(0),
};

export const projectCostSchema = z
  .object(projectCostFields)
  .refine(withRate, RATE_NEEDED)
  .refine(withVatRate, VAT_RATE_NEEDED)
  .refine(({ vatMode, plannedVatAmount }) => (vatMode === "amount") === (plannedVatAmount != null), {
    message: "Enter how much of the bill is VAT",
  })
  .refine(({ plannedAmount, plannedVatAmount }) => (plannedVatAmount ?? 0) <= plannedAmount, {
    message: "The VAT cannot be more than the bill",
  })
  .refine(({ plannedVatAmount }) => plannedVatAmount == null || fitsDecimals(plannedVatAmount, 2), {
    message: "VAT can have at most 2 decimal places",
  })
  .refine(
    ({ plannedAmount, currency }) =>
      fitsDecimals(plannedAmount, currency ? originalCurrencyDecimals(currency) : 2),
    { message: "That amount has too many decimal places" },
  )
  .refine(({ group, shareBasisPoints }) => group === "partners" || shareBasisPoints === 0, {
    message: "Only a partner can have a share of the profit",
  })
  .refine(({ group, currency, vatMode }) => group !== "partners" || (!currency && vatMode !== "amount"), {
    message: "Enter a partner's fixed amount in the workspace currency, with or without VAT",
  });

/** Whether anything more will be paid on a cost, whatever the plan says. */
export const projectCostFinalSchema = z.object({ isFinal: z.boolean() });

/** A cost named while recording its first payment. */
export const newProjectCostSchema = z
  .object({
    group: projectCostGroupSchema,
    name: projectNameSchema,
    ...projectProductVat,
  })
  .refine(withVatRate, VAT_RATE_NEEDED);

const attachableTypeSchema = z.enum(["income", "expense"]);
export const attachablePaymentsSchema = z.object({
  type: attachableTypeSchema,
  search: z.string().trim().max(200),
});
export const samePaymentSchema = z.object({
  type: attachableTypeSchema,
  amount: amountSchema,
  date: dateStringSchema,
});

const paymentProjectFields = {
  projectId: idSchema.nullish(),
  /** What it was for. Empty on income means the client paid. */
  projectCostId: idSchema.nullish(),
  newProjectCost: newProjectCostSchema.nullish(),
};

// ─── Transactions ────────────────────────────────────────────────────────────

export const financialAccountCreateSchema = z
  .object({
    name: z.string().trim().min(1, "name is required").max(100),
    accountClass: financialAccountClassSchema,
    accountType: financialAccountTypeSchema,
    currency: currencySchema,
    openingBalance: z.number().min(0, "openingBalance cannot be negative"),
    openingDate: dateStringSchema,
  })
  .refine(
    (data) =>
      data.accountType === "other" ||
      (["checking", "savings", "cash"].includes(data.accountType)
        ? data.accountClass === "asset"
        : data.accountClass === "liability"),
    { message: "account type does not match its asset or liability class" },
  );

export const financialAccountUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => data.name !== undefined || data.isActive !== undefined, {
    message: "At least one field must be provided for update",
  });

export const accountTransferCreateSchema = z
  .object({
    fromAccountId: idSchema,
    toAccountId: idSchema,
    amount: amountSchema,
    date: dateStringSchema,
    notes: z.string().max(2000).nullish(),
  })
  .refine((data) => data.fromAccountId !== data.toAccountId, {
    message: "Transfer accounts must be different",
  });

export const accountReconciliationSchema = z.object({
  statementDate: dateStringSchema,
  statementBalance: z.number().min(0, "statementBalance cannot be negative"),
});

const importMappingColumnSchema = z.string().trim().min(1).max(200).nullable().optional();

export const transactionImportMappingSchema = z
  .object({
    date: importMappingColumnSchema,
    amount: importMappingColumnSchema,
    debit: importMappingColumnSchema,
    credit: importMappingColumnSchema,
    type: importMappingColumnSchema,
    category: importMappingColumnSchema,
    payee: importMappingColumnSchema,
    notes: importMappingColumnSchema,
    tags: importMappingColumnSchema,
    externalId: importMappingColumnSchema,
    originalCurrency: importMappingColumnSchema,
    originalAmount: importMappingColumnSchema,
    includedFee: importMappingColumnSchema,
    addedFee: importMappingColumnSchema,
  })
  .refine((mapping) => Boolean(mapping.date), { message: "A date column is required" })
  .refine(
    (mapping) => Boolean(mapping.amount || mapping.debit || mapping.credit),
    { message: "An amount or debit/credit column is required" },
  )
  .refine(
    (mapping) => !(mapping.amount && (mapping.debit || mapping.credit)),
    { message: "Use either an amount column or debit/credit columns, not both" },
  )
  .refine(
    (mapping) => Boolean(mapping.originalCurrency) === Boolean(mapping.originalAmount),
    { message: "Match both the original currency and the original amount" },
  )
  .refine(
    (mapping) => !(mapping.includedFee && mapping.addedFee),
    { message: "Match a fee that is inside the amount or one on top of it, not both" },
  );

/** What the user said about imported rows, by line number. */
export const importAnswersSchema = z.record(
  z.string().regex(/^\d+$/),
  z.object({
    match: idSchema.optional(),
    declined: z.array(idSchema).optional(),
    transferAccountId: idSchema.optional(),
    /** The category of the money this row undoes. */
    refundCategory: z.string().trim().min(1).max(100).optional(),
  }).refine((answer) => !(answer.match && answer.transferAccountId), {
    message: "A row can be matched or recorded as a new transfer, not both",
  }).refine((answer) => !answer.refundCategory || !(answer.match || answer.transferAccountId), {
    message: "A refund cannot also be matched or recorded as a transfer",
  }),
);

export const transferChangeSchema = z.object({
  otherAccountId: idSchema,
  accountId: idSchema.nullish(),
  match: idSchema.optional(),
  declined: z.array(idSchema).optional(),
});

export const transactionImportProfileCreateSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  accountId: idSchema,
  mapping: transactionImportMappingSchema,
});

const transactionRuleFields = {
  name: z.string().trim().min(1, "name is required").max(100),
  matchField: z.enum(["payee", "notes"]),
  matchValue: z.string().trim().min(1, "match value is required").max(200),
  transactionType: transactionTypeSchema.nullish(),
  category: z.string().trim().min(1).max(100).nullish(),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  clientId: idSchema.nullish(),
  markReviewed: z.boolean().default(false),
  isActive: z.boolean().default(true),
  priority: z.number().int().min(0).max(1000).default(100),
};

export const transactionRuleCreateSchema = z
  .object(transactionRuleFields)
  .refine(
    (rule) =>
      Boolean(rule.category || rule.clientId || rule.tags.length > 0 || rule.markReviewed),
    { message: "At least one rule action is required" },
  );

export const transactionRuleUpdateSchema = z
  .object({
    ...transactionRuleFields,
    name: transactionRuleFields.name.optional(),
    matchField: transactionRuleFields.matchField.optional(),
    matchValue: transactionRuleFields.matchValue.optional(),
    transactionType: transactionRuleFields.transactionType.optional(),
    category: transactionRuleFields.category.optional(),
    tags: transactionRuleFields.tags.optional(),
    clientId: transactionRuleFields.clientId.optional(),
    markReviewed: transactionRuleFields.markReviewed.optional(),
    isActive: transactionRuleFields.isActive.optional(),
    priority: transactionRuleFields.priority.optional(),
  })
  .refine((rule) => Object.keys(rule).length > 0, { message: "At least one field is required" });

const foreignPaymentFields = {
  originalCurrency: z
    .string()
    .refine(isOriginalCurrency, "Choose a recognised currency for the original amount")
    .nullish(),
  // Fifteen digits at most, so the number the API returns is exactly the one entered.
  originalAmount: z
    .number()
    .positive("The original amount must be above zero")
    .max(999_999_999_999.999, "The original amount is too large")
    .nullish(),
  feeAmount: z
    .number()
    .positive("The fee must be above zero")
    .max(99_999_999.99, "The fee is too large")
    .refine((fee) => fitsDecimals(fee, 2), "The fee can have at most 2 decimal places")
    .nullish(),
};

const vatFields = {
  vatAmount: z
    .number()
    .min(0, "VAT cannot be below zero")
    .max(99_999_999.99, "The VAT is too large")
    .refine((vat) => fitsDecimals(vat, 2), "VAT can have at most 2 decimal places")
    .nullish(),
  vatSettlement: z.boolean().optional(),
};

export const possibleHmrcPaymentSchema = z.object({
  type: z.enum(["income", "expense"]),
  amount: amountSchema,
  date: dateStringSchema,
});

export const vatBasisSchema = z.enum(["invoices", "payments"]);

export const vatSettingsSchema = z.object({
  startDate: boundedDateSchema.nullable(),
  openingBalance: z
    .number()
    .min(-999_999_999_999.99, "That amount is too large")
    .max(999_999_999_999.99, "That amount is too large")
    .refine((amount) => fitsDecimals(Math.abs(amount), 2), "The amount can have at most 2 decimal places")
    .optional(),
  basis: vatBasisSchema.nullish(),
  quarterEnds: z.union([z.literal(0), z.literal(1), z.literal(2)]).nullish(),
});

const invoiceTextSchema = (name: string, max: number) =>
  z.string().trim().min(1, `${name} is required`).max(max, `${name} is too long`);
const invoiceMoneySchema = z
  .number()
  .max(999_999_999.99, "That amount is too large")
  .refine((amount) => fitsDecimals(Math.max(0, amount), 2), "An amount can have at most 2 decimal places");

const matchedAmountSchema = invoiceMoneySchema.positive("The amount for an invoice must be above zero");
/** How much of a payment goes towards the invoice, by payment, when that is not as much as fits. */
const matchedAmountsSchema = z.record(idSchema, matchedAmountSchema).default({});

const invoiceFields = {
  projectId: idSchema.nullish(),
  projectCostId: idSchema.nullish(),
  /** On a credit note, the client that `billedCostsAmount` was chosen for. */
  clientId: idSchema.nullish(),
  party: invoiceTextSchema("The name", 200),
  number: invoiceTextSchema("The invoice number", 60),
  issueDate: boundedDateSchema,
  /** The day its VAT counts, when that is not the issue date. */
  vatDate: boundedDateSchema.nullish(),
  amount: invoiceMoneySchema.positive("The total must be above zero"),
  vatAmount: invoiceMoneySchema.min(0, "VAT cannot be below zero"),
  /**
   * How much of a credit note is for costs billed to the client, which is what their total
   * loses. Null says nobody knows yet. Left out, a change keeps what is saved.
   */
  billedCostsAmount: invoiceMoneySchema.min(0, "The part for billed costs cannot be below zero").nullish(),
  /** Payments to match to it. */
  paymentIds: z.array(idSchema).max(100).default([]),
  amounts: matchedAmountsSchema,
};
const VAT_WITHIN_TOTAL = { message: "The VAT cannot be more than the total" };
const vatWithinTotal = ({ amount, vatAmount }: { amount: number; vatAmount: number }) => vatAmount <= amount;

export const invoiceCreateSchema = z
  .object({
    ...invoiceFields,
    direction: z.enum(["sent", "received"]),
    /** Makes it a credit note, which takes its direction, name and project from the invoice. */
    creditsInvoiceId: idSchema.nullish(),
  })
  .refine(vatWithinTotal, VAT_WITHIN_TOTAL);
export const invoiceUpdateSchema = z.object(invoiceFields).refine(vatWithinTotal, VAT_WITHIN_TOTAL);
export const invoiceMatchSchema = z.object({
  paymentIds: z.array(idSchema).min(1, "Choose a payment").max(100),
  amounts: matchedAmountsSchema,
});
export const invoiceMatchAmountSchema = z.object({ amount: matchedAmountSchema });
/** Whether an old match should count where its invoice belongs, or stay as it is. */
export const partCheckSchema = z.object({ invoiceId: idSchema, transactionId: idSchema, move: z.boolean() });
export const invoicePaymentsSchema = z.object({
  direction: z.enum(["sent", "received"]),
  /** For a credit note, whose payments are refunds. */
  isCredit: z.boolean().default(false),
  projectId: idSchema.nullable(),
  projectCostId: idSchema.nullable(),
  party: z.string().trim().max(200),
  search: z.string().trim().max(200),
});

const invoiceMatchFields = {
  /** An invoice to match it to, as far as it goes. */
  invoiceId: idSchema.nullish(),
  /** Or several, with how much of it goes towards each. */
  invoiceMatches: z.array(z.object({ invoiceId: idSchema, amount: matchedAmountSchema })).max(100).optional(),
};

const rebillVatFields = {
  /** What a payment comes to has no VAT inside it yet, so only an outgoing's fixed price can include it. */
  rebillVatMode: z.enum(["none", "plus"]).nullish(),
  rebillVatRateBasisPoints: z.number().int().min(0).max(10_000, "A VAT rate cannot be above 100%").nullish(),
};

export const transactionCreateSchema = z.object({
  amount: amountSchema,
  grossIncomeAmount: z.number().positive().max(99_999_999.99).nullish(),
  isRefund: z.boolean().optional(),
  ...foreignPaymentFields,
  ...vatFields,
  date: dateStringSchema,
  type: transactionTypeSchema,
  accountId: idSchema.nullish(),
  status: transactionStatusSchema.optional().default("cleared"),
  category: z.string().min(1, "category is required"),
  payee: z.string().trim().max(200).nullish(),
  clientId: idSchema.nullish(),
  ...paymentProjectFields,
  ...rebillVatFields,
  ...invoiceMatchFields,
  givingRecipientId: idSchema.nullish(),
  givingDesignationId: idSchema.nullish(),
  notes: z.string().nullish(),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).optional().default([]),
  receiptStorageId: z.string().nullish(),
});

/** A payment being entered or looked at, as far as it says whether it is a refund. */
export const refundCandidateSchema = z.object({
  id: idSchema.optional(),
  type: transactionTypeSchema,
  payee: z.string().trim().max(200).nullable().default(null),
  notes: z.string().nullable().default(null),
  amount: amountSchema,
  date: dateStringSchema,
});

export const transactionUpdateSchema = z.object({
  amount: amountSchema.optional(),
  grossIncomeAmount: z.number().positive().max(99_999_999.99).nullish(),
  isRefund: z.boolean().optional(),
  ...foreignPaymentFields,
  ...vatFields,
  date: dateStringSchema.optional(),
  type: transactionTypeSchema.optional(),
  accountId: idSchema.nullish(),
  status: transactionStatusSchema.refine((status) => status !== "reconciled", {
    message: "Transactions can only be reconciled through account reconciliation",
  }).optional(),
  needsReview: z.boolean().optional(),
  assignedToUserId: idSchema.nullish(),
  category: z.string().min(1).optional(),
  payee: z.string().trim().max(200).nullish(),
  clientId: idSchema.nullish(),
  ...paymentProjectFields,
  ...rebillVatFields,
  ...invoiceMatchFields,
  givingRecipientId: idSchema.nullish(),
  givingDesignationId: idSchema.nullish(),
  notes: z.string().nullish(),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
  receiptStorageId: z.string().nullish(),
});

export const transactionBulkUpdateSchema = z
  .object({
    ids: z.array(idSchema).min(1).max(100),
    needsReview: z.boolean().optional(),
    assignedToUserId: idSchema.nullish(),
    category: z.string().trim().min(1).max(100).optional(),
    payee: z.string().trim().max(200).nullable().optional(),
  })
  .refine(
    (data) =>
      data.needsReview !== undefined ||
      data.assignedToUserId !== undefined ||
      data.category !== undefined ||
      data.payee !== undefined,
    { message: "At least one bulk change is required" },
  );

export const transactionListFiltersSchema = z
  .object({
    type: transactionTypeSchema.optional(),
    accountId: idSchema.optional(),
    status: transactionStatusSchema.optional(),
    needsReview: z.boolean().optional(),
    assignedToUserId: idSchema.nullish(),
    category: z.string().optional(),
    clientId: idSchema.optional(),
    tag: z.string().trim().min(1).max(30).optional(),
    startDate: dateStringSchema.optional(),
    endDate: dateStringSchema.optional(),
    search: z.string().optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    { message: "startDate must be on or before endDate" },
  )
  .optional()
  .default({});

// ─── Categories ──────────────────────────────────────────────────────────────

export const categoryCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(100),
  type: transactionTypeSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "color must be a hex color"),
  icon: z.string().nullish(),
});

export const categoryUpdateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    icon: z.string().nullish(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.color !== undefined ||
      data.icon !== undefined,
    { message: "At least one field must be provided for update" },
  );

// ─── Budgets ─────────────────────────────────────────────────────────────────

export const budgetPeriodSchema = z.enum(["monthly", "quarterly", "yearly"]);

export const budgetCreateSchema = z
  .object({
    category: z.string().min(1, "category is required"),
    amount: amountSchema,
    period: budgetPeriodSchema,
    startDate: dateStringSchema,
    endDate: dateStringSchema,
    type: transactionTypeSchema,
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: "startDate must be on or before endDate",
  });

export const budgetUpdateSchema = z
  .object({
    category: z.string().min(1).optional(),
    amount: amountSchema.optional(),
    period: budgetPeriodSchema.optional(),
    startDate: dateStringSchema.optional(),
    endDate: dateStringSchema.optional(),
    type: transactionTypeSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    { message: "startDate must be on or before endDate" },
  );

// ─── Analytics ───────────────────────────────────────────────────────────────

export const analyticsPeriodSchema = z.enum([
  "week",
  "weekly",
  "month",
  "monthly",
  "quarter",
  "quarterly",
  "year",
  "yearly",
  "this-year",
  "last-year",
  "custom",
]);

export const analyticsQuerySchema = z
  .object({
    period: analyticsPeriodSchema,
    startDate: dateStringSchema.optional(),
    endDate: dateStringSchema.optional(),
    comparison: z.enum(["previous-period", "previous-year"]).optional(),
  })
  .refine(
    (data) => {
      if (data.period === "custom") {
        return !!data.startDate && !!data.endDate;
      }
      return true;
    },
    { message: "startDate and endDate are required for custom period" },
  )
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    { message: "startDate must be on or before endDate" },
  );

// ─── Recurring Outgoings ─────────────────────────────────────────────────────

// Product scope: recurring outgoings are currently monthly only.
export const outgoingFrequencySchema = z.enum(["monthly"]);

/** Day of month 1-31. */
export const dayOfMonthSchema = z
  .number()
  .int("dayOfMonth must be an integer")
  .min(1, "dayOfMonth must be 1-31")
  .max(31, "dayOfMonth must be 1-31");

export const rebillModeSchema = z.enum(["none", "at_cost", "fixed", "bundled"]);

const outgoingRebillVatFields = { ...rebillVatFields, rebillVatMode: z.enum(["none", "plus", "included"]).nullish() };

export const recurringOutgoingCreateSchema = z
  .object({
    name: z.string().min(1, "name is required").max(100),
    amount: amountSchema,
    type: transactionTypeSchema.optional().default("expense"),
    dayOfMonth: dayOfMonthSchema,
    frequency: outgoingFrequencySchema.optional().default("monthly"),
    category: z.string().max(100).nullish(),
    vendor: z.string().trim().max(100).nullish(),
    clientId: idSchema.nullish(),
    givingRecipientId: idSchema.nullish(),
    givingDesignationId: idSchema.nullish(),
    rebillMode: rebillModeSchema.optional().default("none"),
    rebillAmount: amountSchema.nullish(),
    ...outgoingRebillVatFields,
    startDate: boundedDateSchema.nullish(),
    endDate: boundedDateSchema.nullish(),
    notes: z.string().nullish(),
  })
  .refine(
    (data) => !data.startDate || !data.endDate || data.startDate <= data.endDate,
    { message: "endDate must be on or after startDate" },
  );

export const recurringOutgoingUpdateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    amount: amountSchema.optional(),
    type: transactionTypeSchema.optional(),
    dayOfMonth: dayOfMonthSchema.optional(),
    frequency: outgoingFrequencySchema.optional(),
    category: z.string().max(100).nullish(),
    vendor: z.string().trim().max(100).nullish(),
    clientId: idSchema.nullish(),
    givingRecipientId: idSchema.nullish(),
    givingDesignationId: idSchema.nullish(),
    rebillMode: rebillModeSchema.optional(),
    rebillAmount: amountSchema.nullish(),
    ...outgoingRebillVatFields,
    applyVatToPaid: z.boolean().optional(),
    startDate: boundedDateSchema.nullish(),
    endDate: boundedDateSchema.nullish(),
    notes: z.string().nullish(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.amount !== undefined ||
      data.type !== undefined ||
      data.dayOfMonth !== undefined ||
      data.frequency !== undefined ||
      data.category !== undefined ||
      data.vendor !== undefined ||
      data.clientId !== undefined ||
      data.givingRecipientId !== undefined ||
      data.givingDesignationId !== undefined ||
      data.rebillMode !== undefined ||
      data.rebillAmount !== undefined ||
      data.rebillVatMode !== undefined ||
      data.rebillVatRateBasisPoints !== undefined ||
      data.startDate !== undefined ||
      data.endDate !== undefined ||
      data.notes !== undefined ||
      data.isActive !== undefined,
    { message: "At least one field must be provided for update" },
  )
  .refine(
    (data) => !data.startDate || !data.endDate || data.startDate <= data.endDate,
    { message: "endDate must be on or after startDate" },
  );

export const recurringAmountChangeSchema = z.object({
  amount: amountSchema,
  effectiveFrom: boundedDateSchema,
  note: z.string().trim().max(240).nullish(),
});

// ─── Outgoing Payment Logs ───────────────────────────────────────────────────

/** YYYY-MM-01 format for period month. */
export const periodMonthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-01$/, "periodMonth must be YYYY-MM-01 format")
  .refine(
    (val) => {
      const [y, m] = val.split("-").map(Number);
      const date = new Date(y, m - 1, 1);
      return date.getFullYear() === y && date.getMonth() === m - 1;
    },
    { message: "periodMonth is not a valid calendar month" },
  );

// ─── Debts & Credits ─────────────────────────────────────────────────────────

export const debtTypeSchema = z.enum([
  "credit_card",
  "loan",
  "mortgage",
  "overdraft",
  "other",
]);

export const debtCreditCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(200),
  debtType: debtTypeSchema,
  financialAccountId: idSchema.nullish(),
  lender: z.string().max(200).nullish(),
  currentBalance: z.number().min(0, "balance must be non-negative"),
  creditLimit: z.number().min(0).nullish(),
  interestRate: z.number().min(0).max(100).nullish(),
  minimumPayment: z.number().min(0).nullish(),
  minPaymentPercent: z.number().min(0).max(100).nullish(),
  minPaymentFloor: z.number().min(0).nullish(),
  paymentDayOfMonth: dayOfMonthSchema.nullish(),
  startDate: dateStringSchema.nullish(),
  endDate: dateStringSchema.nullish(),
  notes: z.string().nullish(),
  paymentsInTransactions: z.boolean().optional(),
});

export const debtCreditUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    debtType: debtTypeSchema.optional(),
    financialAccountId: idSchema.nullish(),
    lender: z.string().max(200).nullish(),
    currentBalance: z.number().min(0).optional(),
    creditLimit: z.number().min(0).nullish(),
    interestRate: z.number().min(0).max(100).nullish(),
    minimumPayment: z.number().min(0).nullish(),
    minPaymentPercent: z.number().min(0).max(100).nullish(),
    minPaymentFloor: z.number().min(0).nullish(),
    paymentDayOfMonth: dayOfMonthSchema.nullish(),
    startDate: dateStringSchema.nullish(),
    endDate: dateStringSchema.nullish(),
    notes: z.string().nullish(),
    paymentsInTransactions: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: "At least one field must be provided for update" },
  );

export const balanceLogCreateSchema = z.object({
  balance: z.number().min(0, "balance must be non-negative"),
  notes: z.string().nullish(),
  loggedAt: dateStringSchema,
});

export const debtPaymentCreateSchema = z.object({
  amount: z.number().positive("payment amount must be positive"),
  paidAt: dateStringSchema,
  notes: z.string().nullish(),
});

// ─── Per-APR interest buckets ────────────────────────────────────────────────
//
// A statement may carry several APR lines (a 0% balance transfer next to
// purchases). Buckets accept camelCase or snake_case keys, matching the
// statement routes' convention of accepting both for top-level fields.

export const interestBucketSchema = z.preprocess(
  (value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      return {
        type: v.type,
        label: v.label,
        balanceSubjectToInterest:
          v.balanceSubjectToInterest ?? v.balance_subject_to_interest,
        interestCharged: v.interestCharged ?? v.interest_charged,
        apr: v.apr,
      };
    }
    return value;
  },
  z.object({
    type: z.enum(INTEREST_BUCKET_TYPES),
    // Trim before the length check so trailing space cannot reject a label.
    label: z.string().trim().max(60).nullish(),
    balanceSubjectToInterest: z.number().min(0),
    interestCharged: z.number().min(0),
    apr: z.number().min(0).nullish(),
  }),
);

const interestBreakdownSchema = z
  .array(interestBucketSchema)
  .max(MAX_INTEREST_BUCKETS)
  .nullish();

const debtStatementFields = {
  periodStart: dateStringSchema,
  periodEnd: dateStringSchema,
  statementDate: dateStringSchema,
  dueDate: dateStringSchema.nullish(),
  openingBalance: z.number(),
  closingBalance: z.number(),
  interestCharged: z.number().min(0).default(0),
  feesCharged: z.number().min(0).default(0),
  newSpending: z.number().min(0).nullish(),
  minimumPayment: z.number().min(0).nullish(),
  balanceSubjectToInterest: z.number().min(0).nullish(),
  interestBreakdown: interestBreakdownSchema,
  principalPaid: z.number().min(0).nullish(),
  interestPaid: z.number().min(0).nullish(),
  notes: z.string().nullish(),
};

export const debtStatementCreateSchema = z
  .object({
    ...debtStatementFields,
    paymentEvidence: z.object({
      amount: z.number().min(0).max(99_999_999.99).nullable(),
      credits: z.number().min(0),
      interestAdjustment: z.number().min(0),
    }).optional(),
    recordStatementPayment: z.boolean().optional(),
    paymentsInTransactions: z.boolean().optional(),
  })
  .refine((d) => d.periodEnd >= d.periodStart, {
    message: "period end must not be before period start",
    path: ["periodEnd"],
  });

export const debtStatementUpdateSchema = z
  .object({
    periodStart: dateStringSchema.optional(),
    periodEnd: dateStringSchema.optional(),
    statementDate: dateStringSchema.optional(),
    dueDate: dateStringSchema.nullish(),
    openingBalance: z.number().optional(),
    closingBalance: z.number().optional(),
    interestCharged: z.number().min(0).optional(),
    feesCharged: z.number().min(0).optional(),
    newSpending: z.number().min(0).nullish(),
    minimumPayment: z.number().min(0).nullish(),
    balanceSubjectToInterest: z.number().min(0).nullish(),
    interestBreakdown: interestBreakdownSchema,
    principalPaid: z.number().min(0).nullish(),
    interestPaid: z.number().min(0).nullish(),
    notes: z.string().nullish(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "At least one field must be provided for update",
  })
  .refine(
    (d) => d.periodStart == null || d.periodEnd == null || d.periodEnd >= d.periodStart,
    { message: "period end must not be before period start", path: ["periodEnd"] },
  );

// ─── Loans Given ─────────────────────────────────────────────────────────────

export const loanStatusSchema = z.enum([
  "active",
  "partially_repaid",
  "fully_repaid",
  "defaulted",
]);

export const loanGivenCreateSchema = z.object({
  borrowerName: z.string().min(1, "borrower name is required").max(200),
  amount: z.number().positive("amount must be positive"),
  // Bounded: these two dates delimit the interest schedule, so an implausible
  // one is an unbounded server-side loop rather than a cosmetic mistake.
  loanDate: boundedDateSchema,
  expectedPaybackDate: boundedDateSchema.nullish(),
  /** Rate charged to the borrower, **per month**. There is no annual basis. */
  interestRate: z.number().min(0).max(100).nullish(),
  notes: z.string().nullish(),
});

export const loanGivenUpdateSchema = z
  .object({
    borrowerName: z.string().min(1).max(200).optional(),
    amount: z.number().positive().optional(),
    loanDate: boundedDateSchema.optional(),
    expectedPaybackDate: boundedDateSchema.nullish(),
    // `outstandingBalance` is intentionally not accepted. It is derived from
    // the repayment ledger (`amount − Σ repayments`), and the interest figures
    // are only correct while that identity holds.
    status: loanStatusSchema.optional(),
    interestRate: z.number().min(0).max(100).nullish(),
    notes: z.string().nullish(),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: "At least one field must be provided for update" },
  );

export const loanRepaymentCreateSchema = z.object({
  amount: z.number().positive("amount must be positive"),
  repaymentDate: boundedDateSchema,
  notes: z.string().nullish(),
});

// ─── Investments & Assets ────────────────────────────────────────────────────

export const investmentTypeSchema = z.enum([
  "stock",
  "crypto",
  "forex",
  "property",
  "business",
  "savings",
  "other",
]);

export const investmentEventTypeSchema = z.enum([
  "return",
  "dividend",
  "sale",
  "partial_sale",
  "loss",
  "fee",
]);

export const investmentCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(200),
  investmentType: investmentTypeSchema,
  platform: z.string().max(200).nullish(),
  costBasis: z.number().positive("cost basis must be positive"),
  currentValue: z.number().min(0, "current value must be non-negative"),
  quantity: z.number().positive().nullish(),
  purchaseDate: dateStringSchema,
  notes: z.string().nullish(),
});

export const investmentUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    investmentType: investmentTypeSchema.optional(),
    platform: z.string().max(200).nullish(),
    costBasis: z.number().positive().optional(),
    currentValue: z.number().min(0).optional(),
    quantity: z.number().positive().nullish(),
    purchaseDate: dateStringSchema.optional(),
    notes: z.string().nullish(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: "At least one field must be provided for update" },
  );

export const investmentEventCreateSchema = z.object({
  eventType: investmentEventTypeSchema,
  amount: z.number().positive("amount must be positive"),
  eventDate: dateStringSchema,
  notes: z.string().nullish(),
});

// ─── Goals & Savings Targets ───────────────────────────────────────────────

export const goalCategorySchema = z.enum([
  "emergency_fund",
  "savings",
  "debt_payoff",
  "giving",
  "travel",
  "home",
  "education",
  "business",
  "other",
]);

export const goalCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(200),
  category: goalCategorySchema,
  targetAmount: z.number().positive("target amount must be positive"),
  currentAmount: z.number().min(0, "current amount must be non-negative").optional().default(0),
  targetDate: dateStringSchema.nullish(),
  notes: z.string().nullish(),
});

export const goalUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    category: goalCategorySchema.optional(),
    targetAmount: z.number().positive().optional(),
    currentAmount: z.number().min(0).optional(),
    targetDate: dateStringSchema.nullish(),
    notes: z.string().nullish(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: "At least one field must be provided for update" },
  );

export const goalActivityCreateSchema = z.object({
  type: z.enum(["contribution", "spending"]),
  amount: amountSchema,
  occurredOn: dateStringSchema,
  notes: z.string().max(1000).nullish(),
});

// ─── AI Provider Settings ───────────────────────────────────────────────────

export const aiProviderSchema = z.enum([
  "openai",
  "openrouter",
  "groq",
  "together",
  "ollama",
  "custom",
]);

export const aiProviderSettingsSchema = z.object({
  provider: aiProviderSchema,
  apiEndpoint: z.string().url("Must be a valid URL").min(1, "API endpoint is required"),
  apiKey: z.string().min(1, "API key is required").optional(),
  model: z.string().min(1, "Model is required"),
  isEnabled: z.boolean().default(true),
});

export const aiProviderSettingsUpdateSchema = z.object({
  provider: aiProviderSchema.optional(),
  apiEndpoint: z.string().url().optional(),
  apiKey: z.string().optional(),
  model: z.string().optional(),
  isEnabled: z.boolean().optional(),
});
