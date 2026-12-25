import { and, desc, eq, exists, gt, gte, inArray, isNotNull, isNull, lte, ne, not, notExists, or, sql, type SQL } from "drizzle-orm";
import type { VatBasis, VatQuarterEnds } from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { STANDARD_VAT_BASIS_POINTS, vatOwed, type VatMode, type VatTotals } from "@sika/core/vat";
import { db } from "@/db/client";
import {
  financialAccounts,
  invoicePayments,
  invoices,
  projectCosts,
  projectProducts,
  recurringMoneyOccurrences,
  recurringMoneySettlements,
  recurringOutgoings,
  transactions,
  workspaces,
} from "@/db/schema";
import { normaliseRebillVat, type RebillMode } from "@/lib/rebill";
import { canUseVat, VatError } from "@/lib/vat";
import { settleInvoices } from "./invoices";
import { lockWorkspaceLedger, type LedgerReader } from "./ledger-lock";
import { countedVat, countsAsType } from "./refunds";
import { idSchema, possibleHmrcPaymentSchema, userIdSchema, vatBasisSchema, vatSettingsSchema, workspaceIdSchema } from "./validation";

const UNCHECKED_LIMIT = 50;

// ─── VAT on one payment ──────────────────────────────────────────────────────

export interface VatInput {
  /** Null means not checked. Zero means there is none. */
  vatAmount?: number | null;
  vatSettlement?: boolean;
}

interface VatPayment {
  type: "expense" | "giving" | "income";
  amount: number;
  feeAmount: number | null;
  clientId: string | null;
  originalCurrency: string | null;
}

type StoredVat = Pick<typeof transactions.$inferSelect, "vatAmount" | "vatSettlement">;

const NOT_CHECKED: StoredVat = { vatAmount: null, vatSettlement: false };

async function assertVatOn(executor: LedgerReader, workspaceId: string, before: string) {
  const [workspace] = await executor
    .select({ vatStartDate: workspaces.vatStartDate })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace?.vatStartDate) throw new VatError(`Turn on VAT in Settings before ${before}`);
}

/** The VAT to store for a payment. Call with the workspace ledger locked, so VAT cannot be turned off meanwhile. */
export async function resolvePaymentVat(
  executor: LedgerReader,
  workspaceId: string,
  payment: VatPayment,
  input: VatInput,
  stored: StoredVat = NOT_CHECKED,
): Promise<StoredVat> {
  const recordsVat = input.vatAmount != null || input.vatSettlement === true;
  if (payment.type === "giving") {
    if (recordsVat) throw new VatError("Giving has no VAT to record");
    return NOT_CHECKED;
  }
  if (recordsVat) await assertVatOn(executor, workspaceId, "recording it on a payment");

  if (input.vatSettlement ?? stored.vatSettlement) {
    if (input.vatAmount !== undefined && input.vatAmount !== payment.amount) {
      throw new VatError("A payment to or from HMRC is all VAT. Remove that mark to record a different amount");
    }
    if (payment.clientId) throw new VatError("A payment to or from HMRC cannot belong to a client");
    if (payment.originalCurrency) throw new VatError("A payment to or from HMRC is always in pounds");
    return { vatAmount: String(payment.amount), vatSettlement: true };
  }

  const kept = stored.vatSettlement ? null : stored.vatAmount;
  const vatAmount = input.vatAmount === undefined
    ? kept
    : input.vatAmount === null ? null : String(input.vatAmount);
  if (vatAmount !== null) {
    const vat = toMinorUnits(vatAmount);
    const amount = payment.amount < 0.01 ? 0 : toMinorUnits(payment.amount);
    const fee = payment.feeAmount == null ? 0 : toMinorUnits(payment.feeAmount);
    if (vat > 0 && vat > amount - fee) {
      if (input.vatAmount === undefined) {
        throw new VatError(
          `This payment includes £${fromMinorUnits(vat).toFixed(2)} of VAT, so it cannot be lower than that. Change the VAT first`,
        );
      }
      throw new VatError(
        fee > 0 ? "The VAT cannot be more than the payment without its fee" : "The VAT cannot be more than the payment",
      );
    }
  }
  return { vatAmount, vatSettlement: false };
}

export interface RebillVatInput {
  /** How VAT works on the client's bill. Null means nobody has chosen. */
  rebillVatMode?: VatMode | null;
  rebillVatRateBasisPoints?: number | null;
}

type StoredRebillVat = Pick<typeof transactions.$inferSelect, "rebillVatMode" | "rebillVatRateBasisPoints">;

/** The VAT choice to store for a cost billed to a client. Call with the workspace ledger locked, so VAT cannot be turned off meanwhile. */
export async function resolveRebillVat(
  executor: LedgerReader,
  workspaceId: string,
  rebillMode: RebillMode,
  input: RebillVatInput,
  stored: StoredRebillVat = { rebillVatMode: null, rebillVatRateBasisPoints: null },
): Promise<StoredRebillVat> {
  if (input.rebillVatMode != null) await assertVatOn(executor, workspaceId, "choosing it for a client's bill");
  const { vatMode, vatRateBasisPoints } = normaliseRebillVat(rebillMode, {
    vatMode: input.rebillVatMode === undefined ? stored.rebillVatMode : input.rebillVatMode,
    vatRateBasisPoints: input.rebillVatRateBasisPoints ?? stored.rebillVatRateBasisPoints ?? STANDARD_VAT_BASIS_POINTS,
  });
  return { rebillVatMode: vatMode, rebillVatRateBasisPoints: vatRateBasisPoints };
}

/** The part of an API response that says how VAT works on the client's bill. */
export function rebillVatResponse(row: StoredRebillVat) {
  return { rebill_vat_mode: row.rebillVatMode, rebill_vat_rate_basis_points: row.rebillVatRateBasisPoints };
}

/** The VAT part of a transaction's API response. */
export function vatResponse(row: StoredVat) {
  return {
    vat_amount: row.vatAmount == null ? null : Number(row.vatAmount),
    vat_settlement: row.vatSettlement,
  };
}

/** A payment already in Transactions that could be this HMRC payment, closest in date first. */
export async function findPossibleHmrcPayment(
  workspaceId: string,
  input: { type: string | null; amount: number; date: string | null },
) {
  workspaceIdSchema.parse(workspaceId);
  const { type, amount, date } = possibleHmrcPaymentSchema.parse(input);
  const [row] = await db
    .select()
    .from(transactions)
    .where(and(
      eq(transactions.workspaceId, workspaceId),
      eq(transactions.type, type),
      eq(transactions.amount, String(amount)),
      isNull(transactions.vatAmount),
      isNull(transactions.clientId),
      isNull(transactions.projectId),
      notExists(db.select({ id: invoicePayments.invoiceId }).from(invoicePayments).where(eq(invoicePayments.transactionId, transactions.id))),
      isNull(transactions.originalCurrency),
      eq(transactions.isRefund, false),
    ))
    .orderBy(sql`abs(${transactions.date} - ${date}::date)`, desc(transactions.createdAt), desc(transactions.id))
    .limit(1);
  return row ?? null;
}

// ─── The workspace setting ───────────────────────────────────────────────────

const recordedVat = (workspaceId: string) =>
  and(eq(transactions.workspaceId, workspaceId), gt(transactions.vatAmount, "0"));

/** What settles an occurrence. One with any payment has been billed. */
export const settlementsOf = (executor: LedgerReader) =>
  executor
    .select({ id: recurringMoneySettlements.id })
    .from(recurringMoneySettlements)
    .where(eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id));

/** Whether taking VAT away would change what a past payment, a project price or a client's bill comes to, or hide an invoice in use. */
export async function usesVat(executor: LedgerReader, workspaceId: string) {
  const [payment] = await executor
    .select({ id: transactions.id })
    .from(transactions)
    .where(recordedVat(workspaceId))
    .limit(1);
  if (payment) return true;
  const [cost] = await executor
    .select({ id: projectCosts.id })
    .from(projectCosts)
    .where(and(eq(projectCosts.workspaceId, workspaceId), ne(projectCosts.vatMode, "none")))
    .limit(1);
  if (cost) return true;
  const [product] = await executor
    .select({ id: projectProducts.id })
    .from(projectProducts)
    .where(and(
      eq(projectProducts.workspaceId, workspaceId),
      ne(projectProducts.vatMode, "none"),
      isNotNull(projectProducts.unitPrice),
    ))
    .limit(1);
  if (product) return true;
  for (const billed of [recurringOutgoings, recurringMoneyOccurrences, transactions]) {
    const [cost] = await executor
      .select({ id: billed.id })
      .from(billed)
      .where(and(
        eq(billed.workspaceId, workspaceId),
        isNotNull(billed.clientId),
        inArray(billed.rebillVatMode, ["plus", "included"]),
        // A month whose payment was undone bills nothing until it is paid again.
        billed === recurringMoneyOccurrences ? exists(settlementsOf(executor)) : undefined,
        // Nor does a refund.
        billed === transactions ? eq(transactions.isRefund, false) : undefined,
      ))
      .limit(1);
    if (cost) return true;
  }
  const [invoice] = await executor
    .select({ id: invoices.id })
    .from(invoices)
    .innerJoin(workspaces, eq(workspaces.id, invoices.workspaceId))
    .where(and(eq(invoices.workspaceId, workspaceId), eq(workspaces.vatBasis, "invoices")))
    .limit(1);
  return invoice !== undefined;
}

/** VAT needs a business kept in pounds. Pass what the workspace is about to become. */
export function assertWorkspaceFitsVat(workspace: Pick<typeof workspaces.$inferSelect, "type" | "currency">) {
  if (!canUseVat(workspace)) {
    throw new VatError("VAT is only for business workspaces kept in pounds");
  }
}

/** Turn VAT on, change where it counts from, or turn it off with a null start date. Owner only. */
export async function updateVatSettings(
  userId: string,
  workspaceId: string,
  input: {
    startDate: string | null;
    openingBalance?: number;
    /** Left as it is when empty, because nobody can go back to not having said. */
    basis?: VatBasis | null;
    quarterEnds?: VatQuarterEnds | null;
  },
) {
  userIdSchema.parse(userId);
  idSchema.parse(workspaceId);
  const { startDate, openingBalance, basis, quarterEnds } = vatSettingsSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const [existing] = await tx
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, userId)))
      .limit(1)
      .for("update");
    if (!existing) throw new Error("Workspace not found or unauthorized");

    if (startDate) {
      assertWorkspaceFitsVat(existing);
    } else if (await usesVat(tx, workspaceId)) {
      throw new VatError(
        "VAT cannot be turned off once a payment has VAT recorded, a project price uses it, a client's bill adds it or an invoice is recorded, because past figures would change without warning",
      );
    } else {
      // Kept on refunds only for unmarking them, when it would add VAT to a bill again.
      await tx
        .update(transactions)
        .set({ rebillVatMode: null, rebillVatRateBasisPoints: null })
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.isRefund, true), isNotNull(transactions.rebillVatMode)));
    }
    const [row] = await tx
      .update(workspaces)
      .set({
        vatStartDate: startDate,
        vatOpeningBalance: startDate ? String(openingBalance ?? existing.vatOpeningBalance) : "0",
        vatBasis: startDate ? basis ?? existing.vatBasis : null,
        vatQuarterEnds: startDate ? quarterEnds ?? existing.vatQuarterEnds : null,
        updatedAt: new Date(),
      })
      .where(eq(workspaces.id, workspaceId))
      .returning();
    if (row.vatBasis === "invoices" && existing.vatBasis !== "invoices") await settleInvoices(tx, workspaceId);
    return row;
  });
}

/** Say how VAT is accounted for. Deletes nothing, and "payments" only hides invoices. Owner only. */
export async function chooseVatBasis(userId: string, workspaceId: string, input: unknown) {
  userIdSchema.parse(userId);
  idSchema.parse(workspaceId);
  const basis = vatBasisSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const [row] = await tx
      .update(workspaces)
      .set({ vatBasis: basis, updatedAt: new Date() })
      .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, userId), isNotNull(workspaces.vatStartDate)))
      .returning();
    if (!row) throw new Error("Workspace not found or unauthorized");
    if (basis === "invoices") await settleInvoices(tx, workspaceId);
    return row;
  });
}

// ─── What is owed ────────────────────────────────────────────────────────────

/**
 * The totals behind what is owed, in pence, from the payments that match. Payments only:
 * net worth and safe to spend use it because they do not count unpaid invoices as money.
 */
export async function sumVat(executor: LedgerReader, opening: string, payments: SQL | undefined): Promise<VatTotals> {
  // A refund takes its VAT off the side it undoes, so what is owed is the same with or without the mark.
  const vat = (type: "income" | "expense", settlement: boolean) => sql<string>`coalesce(sum(${countedVat})
    filter (where ${countsAsType} = ${type} and ${transactions.vatSettlement} = ${settlement}), 0)`;
  const [sums] = await executor
    .select({
      collected: vat("income", false),
      reclaimed: vat("expense", false),
      paidToHmrc: vat("expense", true),
      receivedFromHmrc: vat("income", true),
    })
    .from(transactions)
    .where(payments);
  return {
    opening: toMinorUnits(opening),
    collected: toMinorUnits(sums.collected),
    reclaimed: toMinorUnits(sums.reclaimed),
    paidToHmrc: toMinorUnits(sums.paidToHmrc),
    receivedFromHmrc: toMinorUnits(sums.receivedFromHmrc),
  };
}

/**
 * The refund HMRC still owed at the end of a day, which cannot be spent yet. Zero when
 * nothing is due back or VAT is off. Pending payments are left out, as they are from
 * the money it is taken off, so this can differ from the VAT page until they clear.
 */
export async function getVatRefundOwed(workspaceId: string, asOf: string) {
  workspaceIdSchema.parse(workspaceId);
  const [workspace] = await db
    .select({ startDate: workspaces.vatStartDate, opening: workspaces.vatOpeningBalance })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace?.startDate || workspace.startDate > asOf) return 0;
  const totals = await sumVat(db, workspace.opening, and(
    eq(transactions.workspaceId, workspaceId),
    ne(transactions.status, "pending"),
    gte(transactions.date, workspace.startDate),
    lte(transactions.date, asOf),
  ));
  return fromMinorUnits(Math.max(0, -vatOwed(totals)));
}

/**
 * The VAT to take off net worth, or null while VAT is off or has not started. A payment
 * counts here only if the account balances already reflect it, or money would be counted
 * twice: paying HMRC would lower what is owed while the cash still showed. So pending
 * payments are left out, and so is a payment with no account, unless it is from before
 * every account's opening date, when the opening balances already include it. Archived
 * accounts are among them, so archiving one never changes what is owed.
 */
export async function getVatInNetWorth(workspaceId: string, today: string) {
  workspaceIdSchema.parse(workspaceId);
  const [workspace] = await db
    .select({ startDate: workspaces.vatStartDate, opening: workspaces.vatOpeningBalance })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!workspace?.startDate || workspace.startDate > today) return null;

  const sinceStart = and(eq(transactions.workspaceId, workspaceId), gte(transactions.date, workspace.startDate));
  const openedByThen = db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(and(
      eq(financialAccounts.workspaceId, workspaceId),
      lte(financialAccounts.openingDate, transactions.date),
    ));
  const inBalances = and(
    ne(transactions.status, "pending"),
    or(isNotNull(transactions.accountId), notExists(openedByThen)),
  )!;
  const [totals, leftOutCount] = await Promise.all([
    sumVat(db, workspace.opening, and(sinceStart, inBalances)),
    db.$count(transactions, and(sinceStart, gt(transactions.vatAmount, "0"), not(inBalances))),
  ]);
  return { owed: fromMinorUnits(vatOwed(totals)), leftOutCount };
}

/**
 * Roughly what to set aside for HMRC by payments alone, or null while VAT is off. The VAT
 * page counts invoices too, with getVatByQuarter.
 */
export async function getVatPosition(workspaceId: string) {
  workspaceIdSchema.parse(workspaceId);
  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ startDate: workspaces.vatStartDate, opening: workspaces.vatOpeningBalance })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!workspace?.startDate) return null;

    const counted = and(eq(transactions.workspaceId, workspaceId), gte(transactions.date, workspace.startDate));
    const unchecked = and(counted, isNull(transactions.vatAmount), ne(transactions.type, "giving"));
    const totals = await sumVat(tx, workspace.opening, counted);
    const uncheckedCount = await tx.$count(transactions, unchecked);
    const rows = await tx
      .select()
      .from(transactions)
      .where(unchecked)
      .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
      .limit(UNCHECKED_LIMIT);
    const canTurnOff = !await usesVat(tx, workspaceId);

    return {
      startDate: workspace.startDate,
      opening: fromMinorUnits(totals.opening),
      collected: fromMinorUnits(totals.collected),
      reclaimed: fromMinorUnits(totals.reclaimed),
      paidToHmrc: fromMinorUnits(totals.paidToHmrc),
      receivedFromHmrc: fromMinorUnits(totals.receivedFromHmrc),
      owed: fromMinorUnits(vatOwed(totals)),
      uncheckedCount,
      unchecked: rows,
      canTurnOff,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
