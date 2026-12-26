import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
  invoicedParts,
  matchPayments,
  resizeMatch,
  settleVat,
  uninvoiced,
  type VatBooks,
  type VatPayment,
  vatCounted,
  type VatQuarterEnds,
  vatQuarterEndsFrom,
} from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { countsAs } from "@sika/core/refunds";
import { vatOwed } from "@sika/core/vat";
import { db } from "@/db/client";
import {
  clients,
  invoicePayments,
  invoices,
  projectCosts,
  projects,
  transactions,
  workspaces,
} from "@/db/schema";
import {
  creditable,
  creditProblem,
  doubleCounts,
  invoiceBooks,
  InvoiceError,
  invoiceList,
  invoiceName,
  invoicePaymentType,
  invoicePlace,
  type InvoiceRef,
  invoicesOn,
  takeOffFirst,
  vatPayment,
} from "@/lib/invoices";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiInvoicePayment, ApiInvoices, ApiPartCheck } from "@/types";
import * as clientsService from "./clients";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { matchPlace } from "./payment-parts";
import { assertCanJoinProject, assertProject, findCost } from "./projects";
import { isIncomeSinceOptIn, syncIncomeAllocation } from "./stewardship-allocations";
import {
  idSchema,
  invoiceCreateSchema,
  invoiceMatchAmountSchema,
  invoiceMatchSchema,
  invoicePaymentsSchema,
  partCheckSchema,
  invoiceUpdateSchema,
  workspaceIdSchema,
} from "./validation";
import { sumVat } from "./vat";

const LIST_LIMIT = 50;

type Transaction = typeof transactions.$inferSelect;

const pounds = (minor: number) => formatCurrency(fromMinorUnits(minor), "GBP");
const paymentName = (row: { amount: string | number; date: string }) =>
  `the payment of ${formatCurrency(Number(row.amount), "GBP")} on ${formatDate(row.date)}`;
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const optionalAmount = (value: string | null) => (value == null ? null : Number(value));

// ─── Reading ─────────────────────────────────────────────────────────────────

const paymentColumns = {
  id: transactions.id,
  type: transactions.type,
  amount: transactions.amount,
  feeAmount: transactions.feeAmount,
  vatAmount: transactions.vatAmount,
  date: transactions.date,
  payee: transactions.payee,
  category: transactions.category,
  clientId: transactions.clientId,
  projectId: transactions.projectId,
  projectCostId: transactions.projectCostId,
  isRefund: transactions.isRefund,
};

export function invoicePaymentResponse(
  row: Pick<Transaction, keyof typeof paymentColumns>,
  clientName: string | null = null,
): ApiInvoicePayment {
  return {
    id: row.id,
    type: row.type,
    amount: Number(row.amount),
    fee_amount: optionalAmount(row.feeAmount),
    vat_amount: optionalAmount(row.vatAmount),
    date: row.date,
    payee: row.payee,
    category: row.category,
    client_id: row.clientId,
    client_name: clientName,
    project_id: row.projectId,
    project_cost_id: row.projectCostId,
    is_refund: row.isRefund,
  };
}

/** Every invoice with its payments, newest first. */
async function load(executor: LedgerReader, workspaceId: string): Promise<ApiInvoice[]> {
  const rows = await executor
    .select({
      invoice: invoices, projectName: projects.name, costName: projectCosts.name, clientId: clients.id, clientName: clients.name,
    })
    .from(invoices)
    .leftJoin(projects, eq(projects.id, invoices.projectId))
    .leftJoin(clients, eq(clients.id, clientsService.invoiceClientId))
    .leftJoin(projectCosts, eq(projectCosts.id, invoices.projectCostId))
    .where(eq(invoices.workspaceId, workspaceId))
    .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), desc(invoices.id));
  if (rows.length === 0) return [];
  const paid = Map.groupBy(
    await executor
      .select({
        invoiceId: invoicePayments.invoiceId, matched: invoicePayments.amount, countsHere: invoicePayments.hasPlace,
        payment: paymentColumns, clientName: clients.name,
      })
      .from(invoicePayments)
      .innerJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
      .leftJoin(clients, eq(clients.id, transactions.clientId))
      .where(eq(invoicePayments.workspaceId, workspaceId))
      .orderBy(asc(transactions.date), asc(transactions.id)),
    ({ invoiceId }) => invoiceId,
  );
  return rows.map(({ invoice, projectName, costName, clientId, clientName }) => ({
    id: invoice.id,
    direction: invoice.direction,
    project_id: invoice.projectId,
    project_name: projectName,
    cost_id: invoice.projectCostId,
    cost_name: costName,
    client_id: clientId,
    client_name: clientName,
    party: invoice.party,
    number: invoice.number,
    issue_date: invoice.issueDate,
    vat_date: invoice.vatDate,
    amount: Number(invoice.amount),
    vat_amount: Number(invoice.vatAmount),
    credits_invoice_id: invoice.creditsInvoiceId,
    billed_costs_amount: optionalAmount(invoice.billedCostsAmount),
    payments: (paid.get(invoice.id) ?? []).map(({ payment, matched, countsHere, clientName: payer }) => (
      { ...invoicePaymentResponse(payment, payer), matched: Number(matched), counts_here: countsHere }
    )),
  }));
}

interface VatSettings {
  startDate: string;
  opening: string;
  basis: "invoices" | "payments" | null;
  ends: VatQuarterEnds;
}

/** Null while VAT is off. */
export async function vatSettings(executor: LedgerReader, workspaceId: string): Promise<VatSettings | null> {
  const [row] = await executor
    .select({
      startDate: workspaces.vatStartDate,
      opening: workspaces.vatOpeningBalance,
      basis: workspaces.vatBasis,
      ends: workspaces.vatQuarterEnds,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!row?.startDate) return null;
  return {
    ...row,
    startDate: row.startDate,
    ends: (row.ends ?? vatQuarterEndsFrom(row.startDate)) as VatQuarterEnds,
  };
}

const usesInvoices = async (executor: LedgerReader, workspaceId: string) =>
  (await vatSettings(executor, workspaceId))?.basis === "invoices";

/** Figures from different tables have to come from the same moment to agree. */
export const readTogether = <Result>(work: (tx: LedgerTransaction) => Promise<Result>) =>
  db.transaction(work, { isolationLevel: "repeatable read", accessMode: "read only" });

/** Money in or out that can hold VAT. */
export const vatPayments = (workspaceId: string) => and(
  eq(transactions.workspaceId, workspaceId),
  ne(transactions.type, "giving"),
  eq(transactions.vatSettlement, false),
);

const loadPayments = async (executor: LedgerReader, where: SQL | undefined) =>
  (await executor.select(paymentColumns).from(transactions).where(where)).map((row) => invoicePaymentResponse(row));

/** Everything that VAT is counted from. */
export async function loadCounted(executor: LedgerReader, workspaceId: string, { startDate, basis }: VatSettings) {
  const list = basis === "invoices" ? await load(executor, workspaceId) : [];
  const payments = await loadPayments(executor, and(
    vatPayments(workspaceId),
    sql`${transactions.date} >= ${startDate}`,
    sql`${transactions.vatAmount} > 0`,
  ));
  return { list, payments, books: invoiceBooks(list, payments) };
}

/** What is owed altogether, in pence, and the two sums it is made of besides what counted. */
export async function owedOn(executor: LedgerReader, workspaceId: string, settings: VatSettings, books: VatBooks) {
  // Only the payments to and from HMRC are used. What the rest hold comes from the books.
  const { opening, paidToHmrc, receivedFromHmrc } = await sumVat(executor, settings.opening, and(
    eq(transactions.workspaceId, workspaceId),
    eq(transactions.vatSettlement, true),
    sql`${transactions.date} >= ${settings.startDate}`,
  ));
  const collected = vatCounted(books, settings.basis ?? "payments", settings.startDate);
  return {
    opening,
    paidToHmrc,
    receivedFromHmrc,
    owed: vatOwed({ opening, collected, reclaimed: 0, paidToHmrc, receivedFromHmrc }),
  };
}

/** Invoices with what is owed now, for the screens. Empty unless VAT counts by invoice date. */
export async function list(workspaceId: string): Promise<ApiInvoices> {
  workspaceIdSchema.parse(workspaceId);
  return readTogether(async (tx) => {
    const settings = await vatSettings(tx, workspaceId);
    if (settings?.basis !== "invoices") return { vat: null, invoices: [], double_counts: [] };
    const { list: rows, books } = await loadCounted(tx, workspaceId, settings);
    const parties = [...new Set(rows.map(({ party }) => party.trim().toLowerCase()))];
    const alike = rows.length === 0 ? [] : await loadPayments(tx, and(
      vatPayments(workspaceId),
      sql`${transactions.vatAmount} > 0`,
      or(
        inArray(transactions.projectId, [...new Set(rows.flatMap(({ project_id }) => project_id ?? []))]),
        and(isNull(transactions.projectId), inArray(sql`lower(trim(${transactions.payee}))`, parties)),
      ),
    ));
    const { owed } = await owedOn(tx, workspaceId, settings, books);
    return {
      vat: { start_date: settings.startDate, quarter_ends: settings.ends, owed: fromMinorUnits(owed) },
      invoices: rows,
      double_counts: doubleCounts(rows, alike, settings.startDate),
    };
  });
}

/**
 * Payments that could go on an invoice or a credit note: its own project's, those with
 * the same name, or a search of the rest.
 */
export async function listPayments(workspaceId: string, input: unknown): Promise<ApiInvoicePayment[]> {
  workspaceIdSchema.parse(workspaceId);
  const { direction, isCredit, projectId, projectCostId, party, search } = invoicePaymentsSchema.parse(input);
  if (!await usesInvoices(db, workspaceId)) return [];
  const pattern = `%${search}%`;
  const sameParty = sql`lower(trim(${transactions.payee})) = lower(${party})`;
  const matched = sql`(select coalesce(sum(${invoicePayments.amount}), 0) from ${invoicePayments}
    where ${invoicePayments.transactionId} = ${transactions.id})`;
  const rows = await db
    .select({ payment: paymentColumns, clientName: clients.name })
    .from(transactions)
    .leftJoin(clients, eq(clients.id, transactions.clientId))
    .where(and(
      vatPayments(workspaceId),
      eq(transactions.type, (direction === "sent") === isCredit ? "expense" : "income"),
      isCredit ? undefined : eq(transactions.isRefund, false),
      sql`${transactions.amount} - coalesce(${transactions.feeAmount}, 0) > ${matched}`,
      search
        ? or(ilike(transactions.payee, pattern), ilike(transactions.category, pattern), ilike(transactions.notes, pattern))
        : and(
            // Goods paid for in another currency have no UK VAT invoice, unless someone recorded VAT on them.
            or(isNull(transactions.originalCurrency), sql`${transactions.vatAmount} > 0`),
            or(
              projectId && (direction === "sent" || projectCostId)
                ? and(
                    eq(transactions.projectId, projectId),
                    direction === "received"
                      ? eq(transactions.projectCostId, projectCostId!)
                      // A refund to a client is a cost on the project, and any cost could be it.
                      : isCredit ? sameParty : isNull(transactions.projectCostId),
                  )
                : undefined,
              // One already divided between invoices may be partly for this one, wherever it was recorded.
              and(or(isNull(transactions.projectId), sql`${matched} > 0`), sameParty),
            ),
          ),
    ))
    .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
    .limit(LIST_LIMIT);
  return rows.map(({ payment, clientName }) => invoicePaymentResponse(payment, clientName));
}

/** The invoices a payment is on, and how much of it they cover. Empty unless VAT counts by invoice date. */
export async function listForPayment(workspaceId: string, transactionId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(transactionId);
  if (!await usesInvoices(db, workspaceId)) return [];
  const rows = await db
    .select({
      id: invoices.id, number: invoices.number, credits_invoice_id: invoices.creditsInvoiceId, amount: invoicePayments.amount,
    })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .where(and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.transactionId, transactionId)))
    .orderBy(asc(invoices.issueDate), asc(invoices.createdAt), asc(invoices.id));
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

/**
 * Payments matched before their parts counted by invoice, where the two disagree. Someone
 * may have put the payment there on purpose, so no figure moves until a person says.
 */
export async function listChecks(workspaceId: string): Promise<ApiPartCheck[]> {
  workspaceIdSchema.parse(workspaceId);
  const waiting = await db
    .select({ match: invoicePayments, projectName: projects.name, clientId: clients.id, clientName: clients.name })
    .from(invoicePayments)
    .innerJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
    .leftJoin(projects, eq(projects.id, transactions.projectId))
    .leftJoin(clients, eq(clients.id, transactions.clientId))
    .where(and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.needsCheck, true)))
    .orderBy(desc(transactions.date), desc(transactions.id), asc(invoicePayments.invoiceId));
  if (waiting.length === 0) return [];
  const rows = await load(db, workspaceId);
  return waiting.flatMap(({ match, projectName, clientId, clientName }) => {
    const invoice = findInvoice(rows, match.invoiceId);
    const payment = invoice.payments.find(({ id }) => id === match.transactionId)!;
    const place = invoicePlace(invoice);
    // Someone may have settled it since, by moving the payment or changing the invoice.
    if (!place || (place.projectId === payment.project_id && place.clientId === payment.client_id)) return [];
    return [{
      invoice_id: invoice.id,
      invoice_number: invoice.number,
      transaction_id: payment.id,
      payment_amount: payment.amount,
      date: payment.date,
      payee: payment.payee,
      amount: payment.matched,
      counts_on: { project_id: payment.project_id, project_name: projectName, client_id: clientId, client_name: clientName },
      belongs_on: {
        project_id: invoice.project_id,
        project_name: invoice.project_name,
        client_id: invoice.project_id ? null : invoice.client_id,
        client_name: invoice.project_id ? null : invoice.client_name,
      },
    }];
  });
}

/** Count that part where its invoice belongs, or leave it as it is. Either way it is not asked about again. */
export async function answerCheck(workspaceId: string, input: unknown) {
  workspaceIdSchema.parse(workspaceId);
  const { invoiceId, transactionId, move } = partCheckSchema.parse(input);
  // Not `change`, because the figures it is about are shown however VAT is counted.
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const which = and(
      eq(invoicePayments.workspaceId, workspaceId),
      eq(invoicePayments.invoiceId, invoiceId),
      eq(invoicePayments.transactionId, transactionId),
      eq(invoicePayments.needsCheck, true),
    );
    const [waiting] = await tx.select({ id: invoicePayments.invoiceId }).from(invoicePayments).where(which).limit(1);
    if (!waiting) throw new InvoiceError("Someone has already answered this. Reload the page");
    const invoice = findInvoice(await load(tx, workspaceId), invoiceId);
    const payment = invoice.payments.find(({ id }) => id === transactionId)!;
    await tx
      .update(invoicePayments)
      .set(move ? await resolvePart(tx, invoice, [{ id: payment.id, projectId: payment.project_id }]) : { needsCheck: false })
      .where(which);
  });
}

// ─── Changing ────────────────────────────────────────────────────────────────

/** Changes wait for the workspace ledger, so two people cannot match the same money. */
function change<Result>(workspaceId: string, work: (tx: LedgerTransaction) => Promise<Result>) {
  workspaceIdSchema.parse(workspaceId);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    if (!await usesInvoices(tx, workspaceId)) {
      throw new InvoiceError("Choose to count VAT by invoice date in VAT settings before using invoices");
    }
    return work(tx);
  });
}

/** Save the VAT that invoices have given payments, and what that changes in money set aside for giving. */
async function saveVat(
  tx: LedgerTransaction,
  now: readonly VatPayment[],
  settled: readonly VatPayment[],
  /** A payment being created, whose own first allocation is still to come. */
  newPaymentId?: string,
) {
  const stored = new Map(now.map(({ id, vat }) => [id, vat]));
  for (const { id, vat } of settled) {
    if (vat === null || vat === stored.get(id)) continue;
    const [row] = await tx
      .update(transactions)
      .set({ vatAmount: String(fromMinorUnits(vat)), updatedAt: new Date() })
      .where(eq(transactions.id, id))
      .returning();
    if (countsAs(row) === "income" && id !== newPaymentId && await isIncomeSinceOptIn(tx, row)) {
      await syncIncomeAllocation(tx, row, "adjustment", "Income changed");
    }
  }
}

/** What to store on a match, so that the part of the payment on this invoice counts where the invoice belongs. */
async function resolvePart(tx: LedgerTransaction, invoice: ApiInvoice, payments: readonly { id: string; projectId: string | null }[]) {
  const place = invoicePlace(invoice);
  if (invoice.direction === "received" && invoice.project_id && !place && payments.some(({ projectId }) => !projectId)) {
    throw new InvoiceError(`Choose what ${invoiceList([invoice])} is for on the project first`);
  }
  if (place?.projectId) {
    for (const { id } of payments) await assertCanJoinProject(tx, id);
  }
  return {
    hasPlace: place !== null,
    projectId: place?.projectId ?? null,
    projectCostId: place?.costId ?? null,
    clientId: place?.clientId ?? null,
    needsCheck: false,
  };
}

/** Move the part of each payment on this invoice to where the invoice belongs now. */
async function moveParts(tx: LedgerTransaction, workspaceId: string, invoice: ApiInvoice) {
  if (invoice.payments.length === 0) return;
  const part = await resolvePart(tx, invoice, invoice.payments.map(({ id, project_id: projectId }) => ({ id, projectId })));
  await tx.update(invoicePayments).set(part)
    .where(and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.invoiceId, invoice.id)));
}

const findInvoice = (rows: readonly ApiInvoice[], id: string) => {
  const invoice = rows.find((row) => row.id === id);
  if (!invoice) throw new Error("Invoice not found or unauthorized");
  return invoice;
};

function assertFits(asked: number, matched: number, payment: { amount: string | number; date: string }, invoice: ApiInvoice) {
  if (matched < asked) {
    throw new InvoiceError(`Only ${pounds(matched)} of ${paymentName(payment)} fits on ${invoiceList([invoice])}`);
  }
}

/**
 * Match payments to an invoice, each up to what is left of both, or for the amount given.
 * Call with the workspace ledger locked.
 */
async function attach(
  tx: LedgerTransaction,
  workspaceId: string,
  invoiceId: string,
  paymentIds: readonly string[],
  { amounts = {}, newPaymentId }: { amounts?: Readonly<Record<string, number>>; newPaymentId?: string } = {},
) {
  const ids = [...new Set(paymentIds)];
  if (ids.length === 0) return;
  const list = await load(tx, workspaceId);
  const invoice = findInvoice(list, invoiceId);
  const name = invoiceName(invoice);
  const rows = await tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, ids)))
    .for("update");
  if (rows.length < ids.length) throw new Error("Payment not found or unauthorized");

  const books = invoiceBooks(list, rows.map((row) => invoicePaymentResponse(row)));
  const parts = invoicedParts(books);
  for (const row of rows) {
    const payment = sentence(paymentName(row));
    if (row.vatSettlement) throw new InvoiceError(`${payment} is to or from HMRC, so it cannot be on an invoice`);
    if (row.isRefund && !invoice.credits_invoice_id) {
      throw new InvoiceError(`${payment} is marked as a refund, so it can only be on a credit note`);
    }
    if (row.type !== invoicePaymentType(invoice)) {
      throw new InvoiceError(`${name} takes ${invoicePaymentType(invoice) === "income"
        ? "money you received" : "money you paid"}. ${payment} is not that`);
    }
    if (invoice.payments.some(({ id }) => id === row.id)) {
      throw new InvoiceError(`${payment} is already on ${invoiceList([invoice])}`);
    }
    if (uninvoiced(books.payments.find(({ id }) => id === row.id)!, parts.get(row.id)).amount <= 0) {
      throw new InvoiceError(`${payment} is already on ${invoiceList(invoicesOn(list, row.id))}`);
    }
  }
  const asked = new Map(ids.filter((id) => id in amounts).map((id) => [id, toMinorUnits(amounts[id])]));
  const after = matchPayments(books, invoiceId, ids, asked);
  const already = new Set(invoice.payments.map(({ id }) => id));
  const added = after.invoices.find(({ id }) => id === invoiceId)!.payments.filter(({ id }) => !already.has(id));
  if (added.length === 0) {
    throw new InvoiceError(`${name} has nothing left to ${invoice.credits_invoice_id ? "pay back" : "pay"}`);
  }
  for (const [id, amount] of asked) {
    assertFits(amount, added.find((row) => row.id === id)?.amount ?? 0, rows.find((row) => row.id === id)!, invoice);
  }
  const part = await resolvePart(tx, invoice, rows.filter((row) => added.some(({ id }) => id === row.id)));
  await tx.insert(invoicePayments).values(added.map(({ id, amount }) => (
    { invoiceId, transactionId: id, workspaceId, amount: String(fromMinorUnits(amount)), ...part }
  )));
  await saveVat(tx, books.payments, after.payments, newPaymentId);
}

/** Which invoices to match a payment to while saving it. They then decide its VAT. */
export interface InvoiceMatchInput {
  /** One, as far as the payment goes. */
  invoiceId?: string | null;
  /** Or several, with how much of the payment goes towards each. */
  invoiceMatches?: { invoiceId: string; amount: number }[];
}

/**
 * Match one payment to invoices as part of saving the payment itself, and say whether
 * there were any. Call with the workspace ledger locked. Pass `isNew` before the
 * payment's first allocation.
 */
export async function matchSavedPayment(
  tx: LedgerTransaction,
  workspaceId: string,
  { invoiceId, invoiceMatches = [] }: InvoiceMatchInput,
  transactionId: string,
  { isNew = false } = {},
): Promise<boolean> {
  const matches: { invoiceId: string; amount?: number }[] = [...invoiceMatches, ...(invoiceId ? [{ invoiceId }] : [])];
  if (matches.length === 0) return false;
  if (!await usesInvoices(tx, workspaceId)) {
    throw new InvoiceError("Choose to count VAT by invoice date in VAT settings before using invoices");
  }
  for (const { invoiceId: id, amount } of matches) {
    await attach(tx, workspaceId, id, [transactionId], {
      amounts: amount === undefined ? {} : { [transactionId]: amount },
      newPaymentId: isNew ? transactionId : undefined,
    });
  }
  return true;
}

export async function match(workspaceId: string, id: string, input: unknown) {
  idSchema.parse(id);
  const { paymentIds, amounts } = invoiceMatchSchema.parse(input);
  return change(workspaceId, (tx) => attach(tx, workspaceId, id, paymentIds, { amounts }));
}

/** Change how much of a payment goes towards an invoice. The rest of it is then on no invoice. */
export async function changeMatch(workspaceId: string, id: string, transactionId: string, input: unknown) {
  idSchema.parse(id);
  idSchema.parse(transactionId);
  const { amount } = invoiceMatchAmountSchema.parse(input);
  return change(workspaceId, async (tx) => {
    const rows = await load(tx, workspaceId);
    const invoice = findInvoice(rows, id);
    const payment = invoice.payments.find((row) => row.id === transactionId);
    if (!payment) throw new Error("Payment not found or unauthorized");
    const before = invoiceBooks(rows);
    const asked = toMinorUnits(amount);
    const fits = resizeMatch(before, id, transactionId, asked).invoices.find((row) => row.id === id)!
      .payments.find((row) => row.id === transactionId)!.amount;
    assertFits(asked, fits, payment, invoice);
    await tx.update(invoicePayments).set({ amount: String(amount) }).where(and(
      eq(invoicePayments.workspaceId, workspaceId),
      eq(invoicePayments.invoiceId, id),
      eq(invoicePayments.transactionId, transactionId),
    ));
    await settleFrom(tx, workspaceId, before);
  });
}

/** Give the payments on invoices their VAT again, after something about either changed. */
async function settleFrom(tx: LedgerTransaction, workspaceId: string, before: VatBooks) {
  const after = invoiceBooks(await load(tx, workspaceId));
  await saveVat(tx, after.payments, settleVat(before, after));
}

/**
 * Call when invoices come into use, with the workspace ledger locked. While they were
 * hidden, someone could have changed the VAT in a payment that is still on one.
 */
export async function settleInvoices(tx: LedgerTransaction, workspaceId: string) {
  await settleFrom(tx, workspaceId, invoiceBooks(await load(tx, workspaceId)));
}

/** Take a payment off an invoice. Its VAT stays recorded, and counts on the day it moved. */
export async function unmatch(workspaceId: string, id: string, transactionId: string) {
  idSchema.parse(id);
  idSchema.parse(transactionId);
  return change(workspaceId, async (tx) => {
    const before = invoiceBooks(await load(tx, workspaceId));
    const removed = await tx
      .delete(invoicePayments)
      .where(and(
        eq(invoicePayments.workspaceId, workspaceId),
        eq(invoicePayments.invoiceId, id),
        eq(invoicePayments.transactionId, transactionId),
      ))
      .returning({ id: invoicePayments.invoiceId });
    if (removed.length === 0) throw new Error("Payment not found or unauthorized");
    await settleFrom(tx, workspaceId, before);
  });
}

type InvoiceInput = ReturnType<typeof invoiceUpdateSchema.parse>;
type Place = Pick<typeof invoices.$inferSelect, "projectId" | "projectCostId" | "clientId" | "party">;

/** Where an invoice belongs, once everything it names is known to be in this workspace. */
async function resolvePlace(
  tx: LedgerTransaction,
  workspaceId: string,
  direction: ApiInvoice["direction"],
  { projectId, projectCostId, clientId, party }: InvoiceInput,
): Promise<Place> {
  if (projectId) await assertProject(tx, workspaceId, projectId);
  if (projectCostId) {
    if (direction === "sent") throw new InvoiceError("Only an invoice you received can be for a cost");
    if (!projectId) throw new InvoiceError("Choose the project this cost belongs to");
    const cost = await findCost(tx, projectId, projectCostId);
    if (cost.vatMode === "amount") {
      throw new InvoiceError(
        "Import VAT does not go on an invoice. You reclaim it with HMRC's import VAT certificate (C79), so record it on the payment",
      );
    }
  } else if (projectId && direction === "received") {
    throw new InvoiceError("Choose what this invoice is for on the project");
  }
  if (clientId) {
    if (direction === "received") throw new InvoiceError("Only an invoice you sent can have a client");
    if (projectId) throw new InvoiceError("An invoice on a project takes its client from the project. Leave the client empty");
    await clientsService.assertInWorkspace(workspaceId, clientId, tx);
  }
  return { projectId: projectId ?? null, projectCostId: projectCostId ?? null, clientId: clientId ?? null, party };
}

/** Where an invoice already is, which its credit notes share. Its project names the client when it has one. */
const placeOf = ({ project_id: projectId, cost_id: projectCostId, client_id: clientId, party }: ApiInvoice): Place =>
  ({ projectId, projectCostId, clientId: projectId ? null : clientId, party });

/** How much of a credit note comes off what the client owes. Null leaves the question open. */
function billedCosts(invoice: ApiInvoice, { amount, clientId, billedCostsAmount }: InvoiceInput): string | null {
  if (clientId !== undefined && clientId !== invoice.client_id) {
    throw new InvoiceError("The client on this invoice has changed. Reload the page, then say again what the credit note is for");
  }
  if (billedCostsAmount == null) return null;
  if (invoice.direction === "received") throw new InvoiceError("A supplier's credit note does not change what a client owes");
  if (billedCostsAmount > 0 && !invoice.client_id) {
    throw new InvoiceError(invoice.project_id
      ? `Choose the client on the project first, so there is a total for ${invoiceList([invoice])} to come off`
      : `Link ${invoiceList([invoice])} to a client first, so there is a total for it to come off`);
  }
  if (billedCostsAmount > amount) {
    throw new InvoiceError("The part for costs you bill the client cannot be more than the credit note");
  }
  return String(billedCostsAmount);
}

/** A sent number is used once, and a received one once for each supplier. Credit notes are separate. */
async function assertNumberIsFree(
  tx: LedgerTransaction,
  workspaceId: string,
  { id, direction, party, number, isCredit }: {
    id?: string; direction: ApiInvoice["direction"]; party: string; number: string; isCredit: boolean;
  },
) {
  const [taken] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(
      eq(invoices.workspaceId, workspaceId),
      eq(invoices.direction, direction),
      sql`lower(${invoices.number}) = lower(${number})`,
      sql`(${invoices.creditsInvoiceId} is not null) = ${isCredit}`,
      direction === "received" ? sql`lower(${invoices.party}) = lower(${party})` : undefined,
      id ? ne(invoices.id, id) : undefined,
    ))
    .limit(1);
  if (taken) throw new InvoiceError(`You have already recorded this ${isCredit ? "credit note" : "invoice"}`);
}

function assertCreditFits(
  rows: readonly ApiInvoice[],
  invoice: ApiInvoice,
  { amount, vatAmount }: Pick<InvoiceInput, "amount" | "vatAmount">,
  exceptId?: string,
) {
  const problem = creditProblem(
    { amount: toMinorUnits(amount), vat: toMinorUnits(vatAmount) },
    creditable(invoice, rows, exceptId),
  );
  if (problem) throw new InvoiceError(problem.text);
}

/** An invoice still has to hold what its credit notes take off it. */
function assertHoldsCredits(rows: readonly ApiInvoice[], invoice: ApiInvoice, { amount, vatAmount }: InvoiceInput) {
  const now = creditable(invoice, rows);
  const credited = { amount: toMinorUnits(invoice.amount) - now.amount, vat: toMinorUnits(invoice.vat_amount) - now.vat };
  if (toMinorUnits(amount) < credited.amount) {
    throw new InvoiceError(`Credit notes of ${pounds(credited.amount)} reduce it, so it cannot be lower than that`);
  }
  if (toMinorUnits(vatAmount) < credited.vat) {
    throw new InvoiceError(`Credit notes take ${pounds(credited.vat)} of VAT off it, so its VAT cannot be lower than that`);
  }
  const beforeVat = credited.amount - credited.vat;
  if (toMinorUnits(amount) - toMinorUnits(vatAmount) < beforeVat) {
    throw new InvoiceError(`Credit notes take ${pounds(beforeVat)} before VAT off it, so it cannot be lower than that before VAT`);
  }
}

function assertNoBilledCosts({ billedCostsAmount }: InvoiceInput) {
  if (billedCostsAmount != null) throw new InvoiceError("Only a credit note can come off what a client owes");
}

const moneyValues = ({ number, issueDate, vatDate, amount, vatAmount }: InvoiceInput) => ({
  number,
  issueDate,
  vatDate: vatDate ?? issueDate,
  amount: String(amount),
  vatAmount: String(vatAmount),
});

/** Record an invoice or a credit note, and match any payments given with it. */
export async function create(workspaceId: string, input: unknown) {
  const values = invoiceCreateSchema.parse(input);
  return change(workspaceId, async (tx) => {
    let { direction } = values;
    let place: Place;
    let billedCostsAmount: string | null = null;
    const creditsInvoiceId = values.creditsInvoiceId ?? null;
    if (!creditsInvoiceId) assertNoBilledCosts(values);
    if (creditsInvoiceId) {
      const rows = await load(tx, workspaceId);
      const invoice = findInvoice(rows, creditsInvoiceId);
      if (invoice.credits_invoice_id) throw new InvoiceError("A credit note cannot reduce another credit note");
      assertCreditFits(rows, invoice, values);
      direction = invoice.direction;
      place = placeOf(invoice);
      billedCostsAmount = billedCosts(invoice, values);
    } else {
      place = await resolvePlace(tx, workspaceId, direction, values);
    }
    await assertNumberIsFree(tx, workspaceId, {
      direction, party: place.party, number: values.number, isCredit: creditsInvoiceId !== null,
    });
    const id = crypto.randomUUID();
    await tx.insert(invoices).values({
      id, workspaceId, direction, creditsInvoiceId, billedCostsAmount, ...place, ...moneyValues(values),
    });
    await attach(tx, workspaceId, id, values.paymentIds, { amounts: values.amounts });
    return id;
  });
}

/** Replace what an invoice says. Which way it went, and what a credit note reduces, never change. */
export async function update(workspaceId: string, id: string, input: unknown) {
  idSchema.parse(id);
  const values = invoiceUpdateSchema.parse(input);
  return change(workspaceId, async (tx) => {
    const rows = await load(tx, workspaceId);
    const existing = findInvoice(rows, id);
    const before = invoiceBooks(rows);
    const isCredit = existing.credits_invoice_id !== null;
    const matched = existing.payments.reduce((sum, payment) => sum + toMinorUnits(payment.matched), 0);
    if (toMinorUnits(values.amount) < matched) {
      throw new InvoiceError(`${pounds(matched)} of payments are on it. Take one off first`);
    }
    if (isCredit) assertCreditFits(rows, findInvoice(rows, existing.credits_invoice_id!), values, id);
    else assertHoldsCredits(rows, existing, values);
    // A cost that was removed leaves the invoice on its project, where it can still be corrected.
    const place = isCredit ? placeOf(existing) : await resolvePlace(tx, workspaceId, existing.direction, values);
    if (!isCredit) assertNoBilledCosts(values);
    const billedCostsAmount = isCredit
      ? billedCosts(existing, { billedCostsAmount: existing.billed_costs_amount, ...values })
      : null;
    await assertNumberIsFree(tx, workspaceId, {
      id, direction: existing.direction, party: place.party, number: values.number, isCredit,
    });
    const updatedAt = new Date();
    await tx.update(invoices).set({ ...place, ...moneyValues(values), billedCostsAmount, updatedAt }).where(eq(invoices.id, id));
    if (!isCredit) {
      await tx.update(invoices).set({ ...place, updatedAt }).where(eq(invoices.creditsInvoiceId, id));
      if (findInvoice(await load(tx, workspaceId), id).client_id !== existing.client_id) {
        await clientsService.forgetBilledCosts(tx, workspaceId, eq(invoices.creditsInvoiceId, id));
      }
    }
    await settleFrom(tx, workspaceId, before);
    const was = placeOf(existing);
    if (place.projectId !== was.projectId || place.projectCostId !== was.projectCostId || place.clientId !== was.clientId) {
      const moved = (await load(tx, workspaceId)).filter((row) => row.id === id || row.credits_invoice_id === id);
      for (const row of moved) await moveParts(tx, workspaceId, row);
    }
    await attach(tx, workspaceId, id, values.paymentIds, { amounts: values.amounts });
  });
}

/** Its payments stay, and their VAT counts on the days they moved. */
export async function remove(workspaceId: string, id: string) {
  idSchema.parse(id);
  return change(workspaceId, async (tx) => {
    const rows = await load(tx, workspaceId);
    findInvoice(rows, id);
    const credits = rows.filter((row) => row.credits_invoice_id === id).map(({ number }) => number);
    if (credits.length > 0) {
      throw new InvoiceError(`Delete credit note ${credits.join(" and ")} first, because it reduces this invoice`);
    }
    await tx.delete(invoices).where(eq(invoices.id, id));
  });
}

// ─── Keeping matches right when a payment changes ────────────────────────────

/** What a payment is about to become. */
interface NextPayment {
  type: Transaction["type"];
  amount: number;
  feeAmount: number | null;
  vatSettlement: boolean;
  isRefund: boolean;
  /** Set only when someone is changing its VAT. */
  vatAmount?: number | null;
}

/** Why a payment cannot become this while it is on invoices, or null when it can. */
function misfit(next: NextPayment, payment: VatPayment, part: { amount: number; vat: number }, onto: readonly InvoiceRef[]) {
  const on = `on ${invoiceList(onto)}`;
  const off = takeOffFirst(onto);
  if (next.vatSettlement) return `This payment is ${on}, so it cannot be a payment to or from HMRC. ${off}`;
  if (next.type !== payment.type) {
    return `This payment is ${on}, so it has to stay ${payment.type === "income" ? "income" : "an expense"}. ${off}`;
  }
  const amount = vatPayment({
    id: payment.id, type: next.type, amount: next.amount, fee_amount: next.feeAmount, vat_amount: null, date: payment.date,
  }).amount;
  if (amount < part.amount) return `${pounds(part.amount)} of this payment is ${on}, so it cannot be lower than that. ${off}`;
  if (next.vatAmount === undefined) return null;
  const rest = amount - part.amount;
  if (rest === 0) {
    return next.vatAmount !== null && toMinorUnits(next.vatAmount) === part.vat
      ? null
      : `The VAT in this payment comes from ${invoiceList(onto)}. Change it there, or take the payment off first`;
  }
  if (next.vatAmount === null) return null;
  const vat = toMinorUnits(next.vatAmount);
  return vat >= part.vat && vat <= part.vat + rest
    ? null
    : `This payment is ${on}, so its VAT has to be between ${pounds(part.vat)} and ${pounds(part.vat + rest)}`;
}

/**
 * Call before changing or deleting a payment, and call what it returns afterwards, so
 * the VAT in every payment on the same invoices still adds up. Refuses a change that
 * the invoices cannot hold. While VAT counts by payment nobody can see invoices, so
 * the payment is taken off them instead, unless it is only being marked as a refund. What it returns says whether the payment may
 * have changed again. Needs the workspace ledger locked.
 *
 * Taking it off its invoices also takes away where their parts count. A payment on no
 * project or client of its own then goes where its largest part was, so it is not lost there.
 */
export async function holdInvoices(
  tx: LedgerTransaction,
  workspaceId: string,
  transactionId: string,
  /** Left out when the payment is deleted or only its date moves. */
  next?: NextPayment,
): Promise<() => Promise<boolean>> {
  const nothing = async () => false;
  const matches = and(eq(invoicePayments.workspaceId, workspaceId), eq(invoicePayments.transactionId, transactionId));
  const [matched] = await tx.select({ id: invoicePayments.invoiceId }).from(invoicePayments).where(matches).limit(1);
  if (!matched) return nothing;

  const rows = await load(tx, workspaceId);
  const before = invoiceBooks(rows);
  const inUse = await usesInvoices(tx, workspaceId);
  const onto = invoicesOn(rows, transactionId);
  // Marking changes nothing about the money, so it never costs a payment its invoices, even hidden ones.
  if (next?.isRefund && onto.some((invoice) => !invoice.credits_invoice_id)) {
    throw new InvoiceError(`This payment is on ${invoiceList(onto)}, so it is not a refund. ${
      inUse ? takeOffFirst(onto) : "To take it off, choose to count VAT by invoice date in VAT settings first"}`);
  }
  const problem = next && misfit(
    inUse ? next : { ...next, vatAmount: undefined },
    before.payments.find(({ id }) => id === transactionId)!,
    invoicedParts(before).get(transactionId)!,
    onto,
  );
  if (problem && inUse) throw new InvoiceError(problem);
  if (problem) {
    const parts = await tx.delete(invoicePayments).where(matches).returning();
    const place = parts.sort((one, other) => Number(other.amount) - Number(one.amount)).map(matchPlace).find((part) => part?.projectId || part?.clientId);
    const isRefund = place?.clientId && next.type === "expense";
    if (!place || isRefund || next.vatSettlement || next.type !== before.payments.find(({ id }) => id === transactionId)!.type) return nothing;
    return async () => (await tx
      .update(transactions)
      .set({ projectId: place.projectId, projectCostId: place.costId, clientId: place.clientId, updatedAt: new Date() })
      .where(and(eq(transactions.id, transactionId), isNull(transactions.projectId), isNull(transactions.clientId)))
      .returning({ id: transactions.id })).length > 0;
  }
  if (!inUse) return nothing;
  return async () => {
    await settleFrom(tx, workspaceId, before);
    return true;
  };
}

/** The invoices that keep each payment from being replaced by a transfer, by payment. */
export async function invoicesHolding(executor: LedgerReader, workspaceId: string, transactionIds: string[]) {
  const rows = await executor
    .select({ id: invoicePayments.transactionId, number: invoices.number, credits_invoice_id: invoices.creditsInvoiceId })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .innerJoin(workspaces, eq(workspaces.id, invoicePayments.workspaceId))
    .where(and(
      eq(invoicePayments.workspaceId, workspaceId),
      eq(workspaces.vatBasis, "invoices"),
      inArray(invoicePayments.transactionId, transactionIds),
    ))
    .orderBy(asc(invoices.issueDate), asc(invoices.createdAt), asc(invoices.id));
  return Map.groupBy(rows, ({ id }) => id);
}
