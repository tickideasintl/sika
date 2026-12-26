import { createHash } from "node:crypto";
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { exchangeRate, fitsDecimals, originalCurrencyDecimals } from "@sika/core/foreign-payment";
import { toMinorUnits } from "@sika/core/money";
import { countsAs } from "@sika/core/refunds";
import { db } from "@/db/client";
import {
  transactionDocuments,
  transactionReviewEvents,
  transactions,
  users,
  workspaceMemberships,
  workspaces,
} from "@/db/schema";
import type { ApiVatPayment } from "@/types";
import * as clientsService from "./clients";
import * as financialAccountsService from "./financial-accounts";
import * as givingRecipientsService from "./giving-recipients";
import { holdInvoices, type InvoiceMatchInput, matchSavedPayment } from "./invoices";
import { countsForClients } from "./payment-parts";
import { type PaymentProjectInput, resolvePaymentProject } from "./projects";
import { suggestRefunds } from "./refund-suggestions";
import { countedAmount, countsAsType, resolveRefund } from "./refunds";
import * as recurringMoneyOccurrences from "@/lib/recurring-money-occurrences";
import * as transactionRulesService from "./transaction-rules";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { ownerUserId } from "./workspaces";
import type { ImportAnswers } from "@/lib/import-matching";
import { assertStoredObjectInWorkspace } from "./stored-objects";
import { isIncomeSinceOptIn, listPlanVersions, releaseReserves, reverseGiftFulfillments, syncIncomeAllocation } from "./stewardship-allocations";
import {
  type RebillVatInput, rebillVatResponse, resolvePaymentVat, resolveRebillVat, vatResponse, type VatInput,
} from "./vat";
import {
  idSchema,
  limitSchema,
  pageSchema,
  pageSizeSchema,
  transactionCreateSchema,
  transactionBulkUpdateSchema,
  transactionUpdateSchema,
  transactionListFiltersSchema,
  workspaceIdSchema,
} from "./validation";

// ─── Types ───────────────────────────────────────────────────────────────────

type TransactionType = "expense" | "giving" | "income";
type TransactionStatus = "pending" | "cleared" | "reconciled";

export class GivingAttributionError extends Error {}

async function assertGivingAttribution(
  workspaceId: string,
  type: TransactionType,
  clientId?: string | null,
  recipientId?: string | null,
  designationId?: string | null,
  executor: LedgerReader = db,
) {
  if (clientId && type === "giving") {
    throw new GivingAttributionError("Clients cannot be assigned to giving transactions");
  }
  if (!recipientId && !designationId) return;
  if (type !== "giving" || !recipientId) {
    throw new GivingAttributionError(
      "Giving attribution can only be assigned to giving transactions",
    );
  }
  await givingRecipientsService.assertRecipientInWorkspace(workspaceId, recipientId, executor);
  if (designationId) {
    await givingRecipientsService.assertDesignationInWorkspace(
      workspaceId,
      designationId,
      recipientId,
      executor,
    );
  }
}

export class ForeignPaymentError extends Error {}

interface ForeignPayment {
  originalCurrency?: string | null;
  originalAmount?: number | null;
  feeAmount?: number | null;
}

async function assertForeignPayment(
  workspaceId: string,
  amount: number,
  { originalCurrency, originalAmount, feeAmount }: ForeignPayment,
  executor: LedgerReader,
  storedCurrency: string | null = null,
) {
  if (originalCurrency == null && originalAmount == null) {
    if (feeAmount != null) {
      throw new ForeignPaymentError("A fee can only be recorded with an original currency and amount");
    }
    return;
  }
  if (originalCurrency == null || originalAmount == null) {
    throw new ForeignPaymentError("Enter both the original currency and the original amount");
  }
  const decimals = originalCurrencyDecimals(originalCurrency);
  if (!fitsDecimals(originalAmount, decimals)) {
    throw new ForeignPaymentError(
      decimals === 0
        ? `${originalCurrency} amounts have no decimal places`
        : `${originalCurrency} amounts can have at most ${decimals} decimal places`,
    );
  }
  if (feeAmount != null && (amount < 0.01 || toMinorUnits(feeAmount) >= toMinorUnits(amount))) {
    throw new ForeignPaymentError("The fee must be less than the full amount");
  }
  // A workspace can change currency later, which must not block other edits to the payment.
  if (originalCurrency === storedCurrency) return;
  const [workspace] = await executor
    .select({ currency: workspaces.currency })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (workspace?.currency === originalCurrency) {
    throw new ForeignPaymentError(
      `This workspace already uses ${originalCurrency}. Choose a different original currency, or leave it out`,
    );
  }
}

/** The original-currency part of a transaction's API response. */
export function foreignPaymentResponse(
  row: Pick<typeof transactions.$inferSelect, "amount" | "originalCurrency" | "originalAmount" | "feeAmount">,
) {
  return {
    original_currency: row.originalCurrency,
    original_amount: row.originalAmount == null ? null : Number(row.originalAmount),
    fee_amount: row.feeAmount == null ? null : Number(row.feeAmount),
    exchange_rate: exchangeRate(row),
  };
}

/** A payment as the VAT page shows it. */
export function vatPaymentResponse(row: typeof transactions.$inferSelect): ApiVatPayment {
  return {
    id: row.id,
    amount: Number(row.amount),
    ...foreignPaymentResponse(row),
    ...vatResponse(row),
    date: row.date,
    type: row.type,
    is_refund: row.isRefund,
    category: row.category,
    payee: row.payee,
    client_id: row.clientId,
    ...rebillVatResponse(row),
    project_id: row.projectId,
  };
}

export interface ListFilters {
  type?: TransactionType;
  accountId?: string;
  status?: TransactionStatus;
  needsReview?: boolean;
  assignedToUserId?: string | null;
  category?: string;
  clientId?: string;
  tag?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
}

export interface PaginatedFilters extends ListFilters {
  limit: number;
  cursor?: string; // createdAt ISO cursor for keyset pagination
}

export interface CreateInput extends ForeignPayment, VatInput, RebillVatInput, PaymentProjectInput, InvoiceMatchInput {
  amount: number;
  grossIncomeAmount?: number | null;
  /** It undoes money that moved the other way. `category` is then that money's. */
  isRefund?: boolean;
  date: string;
  type: TransactionType;
  accountId?: string | null;
  status?: TransactionStatus;
  category: string;
  payee?: string | null;
  clientId?: string | null;
  givingRecipientId?: string | null;
  givingDesignationId?: string | null;
  notes?: string | null;
  tags?: string[];
  receiptStorageId?: string | null;
}

export interface UpdateInput extends ForeignPayment, VatInput, RebillVatInput, PaymentProjectInput, InvoiceMatchInput {
  amount?: number;
  grossIncomeAmount?: number | null;
  /** It undoes money that moved the other way. `category` is then that money's. */
  isRefund?: boolean;
  date?: string;
  type?: TransactionType;
  accountId?: string | null;
  status?: TransactionStatus;
  needsReview?: boolean;
  assignedToUserId?: string | null;
  category?: string;
  payee?: string | null;
  clientId?: string | null;
  givingRecipientId?: string | null;
  givingDesignationId?: string | null;
  notes?: string | null;
  tags?: string[];
  receiptStorageId?: string | null;
}

export interface ImportInput extends ForeignPayment {
  lineNumber: number;
  amount: number;
  date: string;
  type: TransactionType;
  category: string;
  payee: string | null;
  notes: string | null;
  tags: string[];
  externalId: string | null;
  clientId?: string | null;
  givingRecipientId?: string | null;
  givingDesignationId?: string | null;
  needsReview?: boolean;
  isRefund?: boolean;
  /** The row's date with day and month swapped, when an earlier import may have read it that way. */
  swappedDate?: string;
  /** The fee inside `amount`, in the home currency. */
  fee?: number;
}

interface ImportCandidate
  extends ImportInput,
    recurringMoneyOccurrences.ValidatedImportCandidate {
  fingerprint: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** The payment as it is now, when matching may have changed it. */
async function savedRow(tx: LedgerTransaction, id: string) {
  const [row] = await tx.select().from(transactions).where(eq(transactions.id, id)).limit(1);
  return row;
}

/** An expense tagged to a client is billed to them at cost. Nothing else is billed, and nor is money paid back to them. */
const taggedRebillMode = (type: TransactionType, clientId: string | null | undefined, isRefund: boolean) =>
  type === "expense" && clientId && !isRefund ? "at_cost" : "none";

function genId() {
  return crypto.randomUUID();
}

async function reviewParticipant(workspaceId: string, userId: string) {
  const [participant] = await db
    .select({ id: users.id, name: users.name })
    .from(workspaceMemberships)
    .innerJoin(users, eq(users.id, workspaceMemberships.userId))
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.userId, userId),
        ne(workspaceMemberships.role, "viewer"),
      ),
    )
    .limit(1);
  if (!participant) throw new Error("Reviewer must be an owner or editor in this workspace");
  return participant;
}

function normalizedImportIdentity(row: ImportInput) {
  if (row.externalId) {
    return `external:${row.externalId.trim().toLowerCase()}`;
  }
  return [
    row.date,
    row.amount.toFixed(2),
    row.type,
    row.notes?.trim().toLowerCase().replace(/\s+/g, " ") ?? "",
  ].join("|");
}

function importFingerprints(accountId: string | null) {
  const occurrences = new Map<string, number>();
  return (row: ImportInput) => {
    const identity = normalizedImportIdentity(row);
    const occurrence = row.externalId ? 0 : (occurrences.get(identity) ?? 0);
    occurrences.set(identity, occurrence + 1);
    return createHash("sha256")
      .update(`${accountId ?? "unassigned"}|${identity}|${occurrence}`)
      .digest("hex");
  };
}

function prepareImportCandidates(accountId: string | null, rows: ImportInput[]) {
  const fingerprint = importFingerprints(accountId);
  const swappedFingerprint = importFingerprints(accountId);
  const unreferencedFingerprint = importFingerprints(accountId);
  return rows.map(({ swappedDate, ...row }): ImportCandidate => {
    const swapped = swappedDate
      ? { fingerprint: swappedFingerprint({ ...row, date: swappedDate }), date: swappedDate }
      : undefined;
    const unreferenced = unreferencedFingerprint({ ...row, externalId: null });
    return { ...row, fingerprint: fingerprint(row), swapped, ...(row.externalId && { unreferenced }) };
  });
}

async function validateImport(
  workspaceId: string,
  accountId: string | null,
  rows: ImportInput[],
) {
  workspaceIdSchema.parse(workspaceId);
  if (accountId) {
    const account = await financialAccountsService.assertInWorkspace(
      workspaceId,
      accountId,
    );
    for (const row of rows) {
      financialAccountsService.assertDateIsOpen(account, row.date);
    }
  }
  for (const row of rows) {
    transactionCreateSchema.parse(row);
    await assertGivingAttribution(
      workspaceId,
      row.type,
      row.clientId,
      row.givingRecipientId,
      row.givingDesignationId,
    );
    await assertForeignPayment(workspaceId, row.amount, row, db);
  }
  const classifiedRows = await transactionRulesService.applyToImportRows(
    workspaceId,
    rows,
  );
  return prepareImportCandidates(accountId, classifiedRows);
}

function buildWhere(workspaceId: string, filters: ListFilters) {
  const conditions = [
    eq(transactions.workspaceId, workspaceId),
  ];

  // By how it counts, so the list for a category holds what makes up its total.
  if (filters.type) conditions.push(eq(countsAsType, filters.type));
  if (filters.accountId) conditions.push(eq(transactions.accountId, filters.accountId));
  if (filters.status) conditions.push(eq(transactions.status, filters.status));
  if (filters.needsReview !== undefined) {
    conditions.push(eq(transactions.needsReview, filters.needsReview));
  }
  if (filters.assignedToUserId !== undefined) {
    conditions.push(
      filters.assignedToUserId === null
        ? isNull(transactions.assignedToUserId)
        : eq(transactions.assignedToUserId, filters.assignedToUserId),
    );
  }
  if (filters.category) conditions.push(eq(transactions.category, filters.category));
  if (filters.clientId) conditions.push(countsForClients([filters.clientId])!);
  if (filters.tag) conditions.push(sql`${transactions.tags} @> ${JSON.stringify([filters.tag])}::jsonb`);
  if (filters.startDate) conditions.push(gte(transactions.date, filters.startDate));
  if (filters.endDate) conditions.push(lte(transactions.date, filters.endDate));
  if (filters.search) {
    const pattern = `%${filters.search}%`;
    conditions.push(
      or(
        ilike(transactions.category, pattern),
        ilike(transactions.payee, pattern),
        ilike(transactions.notes, pattern),
        sql`EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(${transactions.tags}) AS tag
          WHERE tag ILIKE ${pattern}
        )`,
      )!,
    );
  }

  return and(...conditions);
}

// Imported rows can share a date and a creation time, so only the id makes the order total.
const newestFirst = [desc(transactions.date), desc(transactions.createdAt), desc(transactions.id)];

// ─── Service functions ───────────────────────────────────────────────────────

/** Full list with optional filters, ordered newest-first. */
export async function list(workspaceId: string, filters: ListFilters = {}) {
  workspaceIdSchema.parse(workspaceId);
  const validFilters = transactionListFiltersSchema.parse(filters);
  return db
    .select()
    .from(transactions)
    .where(buildWhere(workspaceId, validFilters))
    .orderBy(...newestFirst);
}

/** Newest N transactions for the dashboard widget. */
export async function listRecent(workspaceId: string, limit = 5) {
  workspaceIdSchema.parse(workspaceId);
  limitSchema.parse(limit);
  return db
    .select()
    .from(transactions)
    .where(eq(transactions.workspaceId, workspaceId))
    .orderBy(...newestFirst)
    .limit(limit);
}

/**
 * Offset-based pagination (simpler than keyset for the current UI).
 * Returns rows + whether there are more.
 */
export async function listPaginated(
  workspaceId: string,
  filters: ListFilters = {},
  page = 0,
  pageSize = 25,
) {
  workspaceIdSchema.parse(workspaceId);
  const validFilters = transactionListFiltersSchema.parse(filters);
  pageSchema.parse(page);
  pageSizeSchema.parse(pageSize);
  const rows = await db
    .select()
    .from(transactions)
    .where(buildWhere(workspaceId, validFilters))
    .orderBy(...newestFirst)
    .limit(pageSize + 1) // fetch one extra to check hasMore
    .offset(page * pageSize);

  const hasMore = rows.length > pageSize;
  if (hasMore) rows.pop();

  return { rows, hasMore, page, pageSize };
}

/** Fetch a single transaction (null if not found or wrong workspace). */
export async function getById(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const [row] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}

/** The original currency entered most recently, so the form can offer it first. */
export async function lastOriginalCurrency(workspaceId: string) {
  workspaceIdSchema.parse(workspaceId);
  const [row] = await db
    .select({ currency: transactions.originalCurrency })
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), isNotNull(transactions.originalCurrency)))
    .orderBy(desc(transactions.createdAt), desc(transactions.id))
    .limit(1);
  return row?.currency ?? null;
}

/** Create and return the new row. */
export async function create(workspaceId: string, input: CreateInput) {
  workspaceIdSchema.parse(workspaceId);
  transactionCreateSchema.parse(input);
  await assertStoredObjectInWorkspace(workspaceId, input.receiptStorageId);
  const userId = await ownerUserId(workspaceId);
  if (input.status === "reconciled") {
    throw new Error("Transactions can only be reconciled through account reconciliation");
  }
  if (input.clientId) {
    await clientsService.assertInWorkspace(workspaceId, input.clientId);
  }
  await assertGivingAttribution(
    workspaceId,
    input.type,
    input.clientId,
    input.givingRecipientId,
    input.givingDesignationId,
  );
  const id = genId();
  const now = new Date();
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    if (input.accountId) {
      const account = await financialAccountsService.assertInWorkspace(
        workspaceId,
        input.accountId,
        tx,
      );
      financialAccountsService.assertDateIsOpen(account, input.date);
    }
    await assertStoredObjectInWorkspace(workspaceId, input.receiptStorageId, tx);
    await assertForeignPayment(workspaceId, input.amount, input, tx);
    const vat = await resolvePaymentVat(tx, workspaceId, {
      type: input.type,
      amount: input.amount,
      feeAmount: input.feeAmount ?? null,
      clientId: input.clientId ?? null,
      originalCurrency: input.originalCurrency ?? null,
    }, input);
    const isRefund = resolveRefund({ type: input.type, vatSettlement: vat.vatSettlement }, input.isRefund);
    const project = await resolvePaymentProject(tx, workspaceId, {
      type: input.type,
      clientId: input.clientId ?? null,
      vatSettlement: vat.vatSettlement,
      isRefund,
    }, input);
    const rebillVat = await resolveRebillVat(tx, workspaceId, taggedRebillMode(input.type, input.clientId, isRefund), input);
    const [row] = await tx
      .insert(transactions)
      .values({
        id,
        userId,
        workspaceId,
        amount: String(input.amount),
        isRefund,
        grossIncomeAmount: input.type === "income" && !isRefund && input.grossIncomeAmount != null
          ? String(input.grossIncomeAmount) : null,
        originalCurrency: input.originalCurrency ?? null,
        originalAmount: input.originalAmount == null ? null : String(input.originalAmount),
        feeAmount: input.feeAmount == null ? null : String(input.feeAmount),
        ...vat,
        date: input.date,
        type: input.type,
        accountId: input.accountId ?? null,
        status: input.status ?? "cleared",
        category: input.category,
        payee: input.payee?.trim() || null,
        clientId: input.clientId ?? null,
        ...project,
        ...rebillVat,
        givingRecipientId: input.givingRecipientId ?? null,
        givingDesignationId: input.givingDesignationId ?? null,
        notes: input.notes ?? null,
        tags: input.tags ?? [],
        receiptStorageId: input.receiptStorageId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    const matched = await matchSavedPayment(tx, workspaceId, input, id, { isNew: true });
    const saved = matched ? await savedRow(tx, id) : row;
    await syncIncomeAllocation(tx, saved, "allocation");
    return saved;
  });
}

export async function reviewImport(
  workspaceId: string,
  accountId: string | null,
  rows: ImportInput[],
) {
  const candidates = await validateImport(workspaceId, accountId, rows);
  const result = await recurringMoneyOccurrences.importTransactions(workspaceId, {
    mode: "preview",
    accountId,
    candidates,
  });
  const settled = new Set([...result.matchedLineNumbers, ...result.duplicateLineNumbers]);
  const asked = candidates.filter(({ lineNumber }) => !settled.has(lineNumber));
  const suggestions = await suggestRefunds(workspaceId, asked);
  const refunds = asked.flatMap(({ lineNumber }, index) => {
    const suggestion = suggestions[index];
    return suggestion ? [{ lineNumber, ...suggestion }] : [];
  });
  return {
    ready: result.ready,
    duplicateLineNumbers: result.duplicateLineNumbers,
    ...(result.questions.length > 0 && { questions: result.questions }),
    ...(refunds.length > 0 && { refunds }),
    ...(result.matchedLineNumbers.length > 0 && {
      matchedLineNumbers: result.matchedLineNumbers,
    }),
  };
}

export async function importRows(
  workspaceId: string,
  accountId: string | null,
  rows: ImportInput[],
  /** The currency the rows were read in. */
  currency?: string,
  /** What the user said about rows that may already be recorded, or are transfers. */
  answers: ImportAnswers = {},
) {
  const candidates = await validateImport(workspaceId, accountId, rows.map((row) => {
    const category = answers[row.lineNumber]?.refundCategory;
    return category === undefined ? row
      : { ...row, category, isRefund: resolveRefund({ type: row.type, vatSettlement: false }, true) };
  }));
  const result = await recurringMoneyOccurrences.importTransactions(workspaceId, {
    mode: "commit",
    accountId,
    candidates,
    currency,
    answers,
  });
  return {
    importedIds: result.importedIds,
    duplicateLineNumbers: result.duplicateLineNumbers,
    ...(result.transferLineNumbers.length > 0 && { transferLineNumbers: result.transferLineNumbers }),
    ...(result.linkedLineNumbers.length > 0 && { linkedLineNumbers: result.linkedLineNumbers }),
    ...(result.matchedLineNumbers.length > 0 && {
      matchedLineNumbers: result.matchedLineNumbers,
    }),
  };
}

export async function bulkUpdateMetadata(
  workspaceId: string,
  input: {
    ids: string[];
    needsReview?: boolean;
    assignedToUserId?: string | null;
    category?: string;
    payee?: string | null;
  },
  actorUserId?: string,
) {
  workspaceIdSchema.parse(workspaceId);
  const validInput = transactionBulkUpdateSchema.parse(input);
  const ids = [...new Set(validInput.ids)];
  const actorParticipant = actorUserId
    ? await reviewParticipant(workspaceId, actorUserId)
    : null;
  const assignee = validInput.assignedToUserId
    ? await reviewParticipant(workspaceId, validInput.assignedToUserId)
    : null;
  const reviewChangedAt = new Date();
  return db.transaction(async (tx) => {
    if (validInput.category !== undefined) await lockWorkspaceLedger(tx, workspaceId);
    const owned = await tx
      .select({
        id: transactions.id,
        needsReview: transactions.needsReview,
        assignedToUserId: transactions.assignedToUserId,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          inArray(transactions.id, ids),
        ),
      );
    if (owned.length !== ids.length) {
      throw new Error("One or more transactions were not found in this workspace");
    }
    const rows = await tx
      .update(transactions)
      .set({
        ...(validInput.needsReview !== undefined && {
          needsReview: validInput.needsReview,
          reviewedAt: validInput.needsReview
            ? null
            : sql`case when ${transactions.needsReview} then ${reviewChangedAt} else ${transactions.reviewedAt} end`,
          reviewedByUserId: validInput.needsReview
            ? null
            : sql`case when ${transactions.needsReview} then ${actorUserId ?? null} else ${transactions.reviewedByUserId} end`,
        }),
        ...(validInput.assignedToUserId !== undefined && {
          assignedToUserId: validInput.assignedToUserId,
        }),
        ...(validInput.category !== undefined && { category: validInput.category }),
        ...(validInput.payee !== undefined && { payee: validInput.payee || null }),
        updatedAt: new Date(),
      })
      .where(inArray(transactions.id, ids))
      .returning();
    if (validInput.category !== undefined && rows.some((row) => countsAs(row) === "income")) {
      const versions = await listPlanVersions(workspaceId, tx);
      for (const row of rows) {
        if (countsAs(row) === "income") {
          await syncIncomeAllocation(tx, row, "adjustment", "Income category changed", versions);
        }
      }
    }
    if (actorParticipant) {
      const events = owned.flatMap((row) => {
        const entries: Array<typeof transactionReviewEvents.$inferInsert> = [];
        if (
          validInput.assignedToUserId !== undefined &&
          validInput.assignedToUserId !== row.assignedToUserId
        ) {
          entries.push({
            id: genId(),
            workspaceId,
            transactionId: row.id,
            action: assignee ? "assigned" : "unassigned",
            actorUserId: actorParticipant.id,
            actorName: actorParticipant.name,
            assignedToUserId: assignee?.id ?? null,
            assignedToName: assignee?.name ?? null,
          });
        }
        if (validInput.needsReview !== undefined && validInput.needsReview !== row.needsReview) {
          entries.push({
            id: genId(),
            workspaceId,
            transactionId: row.id,
            action: validInput.needsReview ? "reopened" : "reviewed",
            actorUserId: actorParticipant.id,
            actorName: actorParticipant.name,
          });
        }
        return entries;
      });
      if (events.length > 0) await tx.insert(transactionReviewEvents).values(events);
    }
    return rows.map((row) => row.id);
  });
}

/** Partial update. Throws if not found / unauthorized. */
export async function update(workspaceId: string, id: string, input: UpdateInput, actorUserId?: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  transactionUpdateSchema.parse(input);
  await assertStoredObjectInWorkspace(workspaceId, input.receiptStorageId);
  const actor = actorUserId
    ? await reviewParticipant(workspaceId, actorUserId)
    : null;
  const assignee = input.assignedToUserId
    ? await reviewParticipant(workspaceId, input.assignedToUserId)
    : null;
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    await assertStoredObjectInWorkspace(workspaceId, input.receiptStorageId, tx);
    const [existing] = await tx.select().from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)))
      .limit(1).for("update");
    if (!existing) throw new Error("Transaction not found or unauthorized");

    if (
      existing.status === "reconciled" &&
      (input.amount !== undefined ||
        input.date !== undefined ||
        input.type !== undefined ||
        input.accountId !== undefined ||
        input.status !== undefined)
    ) {
      throw new Error("Reconciled transaction ledger fields cannot be changed");
    }

    const changesLedger =
      input.amount !== undefined ||
      input.date !== undefined ||
      input.type !== undefined ||
      input.accountId !== undefined ||
      input.status !== undefined;
    const changesAllocation = changesLedger || input.grossIncomeAmount !== undefined ||
      input.vatAmount !== undefined || input.vatSettlement !== undefined || input.isRefund !== undefined || input.category !== undefined || input.tags !== undefined;
    const changesGiftAttribution = input.givingRecipientId !== undefined ||
      input.givingDesignationId !== undefined;
    if (changesLedger && existing.workspaceId) {
      const effectiveDate = input.date ?? existing.date;
      const affectedAccountIds = new Set(
        [existing.accountId, input.accountId === undefined ? existing.accountId : input.accountId].filter(
          (accountId): accountId is string => Boolean(accountId),
        ),
      );
      for (const accountId of affectedAccountIds) {
        const account = await financialAccountsService.assertInWorkspace(
          existing.workspaceId,
          accountId,
          tx,
        );
        financialAccountsService.assertDateIsOpen(
          account,
          accountId === existing.accountId ? existing.date : effectiveDate,
        );
        if (accountId === existing.accountId && effectiveDate !== existing.date) {
          financialAccountsService.assertDateIsOpen(account, effectiveDate);
        }
      }
    } else if (input.accountId && !existing.workspaceId) {
      throw new Error("This transaction has no workspace, so it cannot be assigned to an account");
    }

    if (input.clientId && input.clientId !== existing.clientId) {
      // Checked against the row's own workspace, so a client from another
      // workspace cannot be attached to this money.
      if (!existing.workspaceId) {
        throw new Error("This transaction has no workspace, so it cannot be attributed");
      }
      await clientsService.assertInWorkspace(existing.workspaceId, input.clientId, tx);
    }

    const effectiveType = input.type ?? existing.type;
    // A project brings its own client, so joining one takes off the payment's.
    const clientId = input.projectId && input.clientId === undefined ? null : input.clientId;
    const effectiveClientId = clientId === undefined ? existing.clientId : clientId;
    const effectiveRecipientId =
      input.givingRecipientId === undefined
        ? existing.givingRecipientId
        : input.givingRecipientId;
    const effectiveDesignationId =
      input.givingDesignationId === undefined
        ? existing.givingDesignationId
        : input.givingDesignationId;
    if (!existing.workspaceId) {
      if (effectiveRecipientId || effectiveDesignationId) {
        throw new GivingAttributionError("This transaction has no workspace, so it cannot be attributed");
      }
    } else if (
      input.type !== undefined ||
      input.clientId !== undefined ||
      input.givingRecipientId !== undefined ||
      input.givingDesignationId !== undefined
    ) {
      await assertGivingAttribution(
        existing.workspaceId,
        effectiveType,
        effectiveClientId,
        effectiveRecipientId,
        effectiveDesignationId,
        tx,
      );
    }

    if (input.type !== undefined && input.type !== existing.type) {
      await recurringMoneyOccurrences.assertChange(workspaceId, {
        kind: "transaction-type",
        transactionId: id,
        nextType: input.type,
      }, tx);
    }

    if (existing.type === "giving" && effectiveType !== "giving") {
      const [document] = await tx
        .select({ id: transactionDocuments.id })
        .from(transactionDocuments)
        .where(eq(transactionDocuments.transactionId, id))
        .limit(1);
      if (document) {
        throw new GivingAttributionError(
          "Remove this gift's supporting documents before changing its type",
        );
      }
    }

    if (
      input.amount !== undefined ||
      input.originalCurrency !== undefined ||
      input.originalAmount !== undefined ||
      input.feeAmount !== undefined
    ) {
      const stored = foreignPaymentResponse(existing);
      await assertForeignPayment(workspaceId, input.amount ?? Number(existing.amount), {
        originalCurrency: input.originalCurrency === undefined ? stored.original_currency : input.originalCurrency,
        originalAmount: input.originalAmount === undefined ? stored.original_amount : input.originalAmount,
        feeAmount: input.feeAmount === undefined ? stored.fee_amount : input.feeAmount,
      }, tx, stored.original_currency);
    }

    const isRefund = resolveRefund(
      { type: effectiveType, vatSettlement: input.vatSettlement ?? existing.vatSettlement },
      input.isRefund,
      existing,
    );
    if (isRefund && !existing.isRefund) {
      await recurringMoneyOccurrences.assertChange(workspaceId, { kind: "transaction-refund", transactionId: id }, tx);
    }

    const changesVat = [
      input.amount, input.type, input.feeAmount, input.originalCurrency,
      clientId, input.vatAmount, input.vatSettlement,
    ].some((value) => value !== undefined);
    const next = {
      type: effectiveType,
      amount: input.amount ?? Number(existing.amount),
      feeAmount: input.feeAmount === undefined
        ? (existing.feeAmount == null ? null : Number(existing.feeAmount))
        : input.feeAmount,
      vatSettlement: input.vatSettlement ?? existing.vatSettlement,
      isRefund,
      // The form sends the VAT back as it was when nobody touched it.
      vatAmount: input.vatAmount === (existing.vatAmount == null ? null : Number(existing.vatAmount))
        ? undefined
        : input.vatAmount,
    };
    const settleInvoices = await holdInvoices(tx, workspaceId, id, next);
    const vat = changesVat && await resolvePaymentVat(tx, workspaceId, {
      type: effectiveType,
      amount: next.amount,
      feeAmount: next.feeAmount,
      clientId: effectiveClientId,
      originalCurrency: input.originalCurrency === undefined ? existing.originalCurrency : input.originalCurrency,
    }, input, existing);
    const project = await resolvePaymentProject(tx, workspaceId, {
      type: effectiveType,
      clientId: effectiveClientId,
      vatSettlement: vat ? vat.vatSettlement : existing.vatSettlement,
      isRefund,
    }, input, existing);
    // A choice made for one client says nothing about the next.
    const sameClient = effectiveClientId === existing.clientId;
    // A refund is not billed, but keeps the choice in case it was marked by mistake.
    const rebillVat = isRefund && sameClient && effectiveType === existing.type ? {} : await resolveRebillVat(
      tx,
      workspaceId,
      taggedRebillMode(effectiveType, effectiveClientId, isRefund),
      input,
      sameClient ? existing : undefined,
    );

    const [updated] = await tx
      .update(transactions)
      .set({
        ...(input.amount !== undefined && { amount: String(input.amount) }),
        ...(input.originalCurrency !== undefined && { originalCurrency: input.originalCurrency }),
        ...(input.originalAmount !== undefined && {
          originalAmount: input.originalAmount === null ? null : String(input.originalAmount),
        }),
        ...(input.feeAmount !== undefined && {
          feeAmount: input.feeAmount === null ? null : String(input.feeAmount),
        }),
        ...vat,
        isRefund,
        // A refund has no gross income to give from, but keeps the figure in case it was marked by mistake.
        ...(effectiveType !== "income" ? { grossIncomeAmount: null } : !isRefund && input.grossIncomeAmount !== undefined
          ? { grossIncomeAmount: input.grossIncomeAmount === null ? null : String(input.grossIncomeAmount) }
          : {}),
        ...(input.date !== undefined && { date: input.date }),
        ...(input.type !== undefined && { type: input.type }),
        ...(input.accountId !== undefined && { accountId: input.accountId ?? null }),
        ...(input.status !== undefined && { status: input.status }),
        ...(input.needsReview !== undefined && { needsReview: input.needsReview }),
        ...(input.needsReview !== undefined && input.needsReview !== existing.needsReview && {
          reviewedAt: input.needsReview ? null : new Date(),
          reviewedByUserId: input.needsReview ? null : (actorUserId ?? null),
        }),
        ...(input.assignedToUserId !== undefined && {
          assignedToUserId: input.assignedToUserId,
        }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.payee !== undefined && { payee: input.payee?.trim() || null }),
        ...(clientId !== undefined && { clientId }),
        ...project,
        ...rebillVat,
        ...(input.givingRecipientId !== undefined && {
          givingRecipientId: input.givingRecipientId ?? null,
        }),
        ...(input.givingDesignationId !== undefined && {
          givingDesignationId: input.givingDesignationId ?? null,
        }),
        ...(input.notes !== undefined && { notes: input.notes }),
        ...(input.tags !== undefined && { tags: input.tags }),
        ...(input.receiptStorageId !== undefined && { receiptStorageId: input.receiptStorageId }),
        updatedAt: new Date(),
      })
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)))
      .returning();
    const settled = await settleInvoices();
    const matched = await matchSavedPayment(tx, workspaceId, input, id);
    const row = settled || matched ? await savedRow(tx, id) : updated;
    if (changesAllocation && (countsAs(existing) === "income" || countsAs(row) === "income")) {
      const refundChanged = row.isRefund !== existing.isRefund;
      const vatChanged = row.vatAmount !== existing.vatAmount || row.vatSettlement !== existing.vatSettlement;
      const incomeChanged = row.amount !== existing.amount || row.grossIncomeAmount !== existing.grossIncomeAmount ||
        row.date !== existing.date || row.type !== existing.type || row.status !== existing.status ||
        row.category !== existing.category || JSON.stringify(row.tags) !== JSON.stringify(existing.tags);
      // Marking an old payment, with the category it needs, says nothing about giving from before the plan.
      if (refundChanged || vatChanged ? (incomeChanged && !refundChanged) || await isIncomeSinceOptIn(tx, row) : incomeChanged) {
        const note = !refundChanged ? "Income changed" : row.isRefund ? "Marked as a refund" : "No longer marked as a refund";
        await syncIncomeAllocation(tx, row, "adjustment", note);
      }
    }
    if ((changesLedger || changesGiftAttribution) && existing.type === "giving" && (
      row.type !== "giving" || row.status === "pending" || Number(row.amount) < Number(existing.amount) ||
      row.date !== existing.date || row.givingRecipientId !== existing.givingRecipientId ||
      row.givingDesignationId !== existing.givingDesignationId
    )) {
      await reverseGiftFulfillments(tx, existing);
    }
    if (actor) {
      const events: Array<typeof transactionReviewEvents.$inferInsert> = [];
      if (
        input.assignedToUserId !== undefined &&
        input.assignedToUserId !== existing.assignedToUserId
      ) {
        events.push({
          id: genId(),
          workspaceId: existing.workspaceId,
          transactionId: id,
          action: assignee ? "assigned" : "unassigned",
          actorUserId: actor.id,
          actorName: actor.name,
          assignedToUserId: assignee?.id ?? null,
          assignedToName: assignee?.name ?? null,
        });
      }
      if (input.needsReview !== undefined && input.needsReview !== existing.needsReview) {
        events.push({
          id: genId(),
          workspaceId: existing.workspaceId,
          transactionId: id,
          action: input.needsReview ? "reopened" : "reviewed",
          actorUserId: actor.id,
          actorName: actor.name,
        });
      }
      if (events.length > 0) await tx.insert(transactionReviewEvents).values(events);
    }
    return row;
  });
}

export async function listReviewHistory(workspaceId: string, transactionId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(transactionId);
  const transaction = await getById(workspaceId, transactionId);
  if (!transaction) {
    throw new Error("Transaction not found or unauthorized");
  }
  return db
    .select()
    .from(transactionReviewEvents)
    .where(eq(transactionReviewEvents.transactionId, transactionId))
    .orderBy(desc(transactionReviewEvents.createdAt));
}

/** Delete a transaction. Throws if not found / unauthorized. */
export async function remove(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const [existing] = await tx.select().from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)))
      .limit(1).for("update");
    if (!existing) throw new Error("Transaction not found or unauthorized");
    if (existing.status === "reconciled") {
      throw new Error("Reconciled transactions cannot be deleted");
    }
    if (existing.accountId) {
      const account = await financialAccountsService.assertInWorkspace(workspaceId, existing.accountId, tx);
      financialAccountsService.assertDateIsOpen(account, existing.date);
    }
    await releaseReserves(tx, existing);
    const settleInvoices = await holdInvoices(tx, workspaceId, id);
    await tx.delete(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId)));
    await settleInvoices();
  });
}

/**
 * Sum of what each payment counts for, without its VAT, grouped by how it counts and category for a date range.
 */
export async function sumByTypeAndCategory(
  workspaceId: string,
  startDate: string,
  endDate: string,
) {
  workspaceIdSchema.parse(workspaceId);
  return db
    .select({
      type: countsAsType,
      category: transactions.category,
      total: sql<string>`sum(${countedAmount})`.as("total"),
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        gte(transactions.date, startDate),
        lte(transactions.date, endDate),
      ),
    )
    .groupBy(countsAsType, transactions.category);
}
