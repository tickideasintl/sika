import { and, asc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { invoiceShares } from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { db } from "@/db/client";
import {
  clients,
  invoicePayments,
  invoices,
  projects,
  recurringMoneySettlements,
  recurringMoneyOccurrences,
  recurringOutgoings,
  transactionRules,
  transactions,
  workspaces,
} from "@/db/schema";
import {
  buildClientStatement,
  type ClientStatement,
  type ClientStatementRawEntry,
  type ClientStatementService,
  formatStatementCurrency,
} from "@/lib/client-statement";
import {
  type Bill,
  billFor,
  type ClientCredit,
  expectedPerCycle,
  isAllRefund,
  refundsOffTotal,
  rollUpClient,
  withoutRefund,
  type ClientRollup,
  type FrontedPayment,
  type RebillMode,
  type RefundedPart,
  type TaggedPayment,
} from "@/lib/rebill";
import { getCurrentUtcDate } from "@/lib/outgoings-date";
import { isScheduleActiveOnDate, resolveEffectiveAmount } from "@/lib/recurring-schedule";
import { loadAmountChangesBySchedule } from "./recurring-outgoings";
import {
  clientCreateSchema,
  clientUpdateSchema,
  idSchema,
  workspaceIdSchema,
} from "./validation";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { ownerUserId } from "./workspaces";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CreateInput {
  name: string;
  contactEmail?: string | null;
  notes?: string | null;
}

export interface UpdateInput {
  name?: string;
  contactEmail?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

/** A client plus everything the list and detail views need to show. */
export interface ClientWithRollup extends ClientRollup {
  id: string;
  name: string;
  contactEmail: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Active recurring costs carried for this client. */
  serviceCount: number;
  /** What those cost per month, at the current schedule. */
  monthlyFronted: number;
  /** Payments whose VAT needs a look before the figures are relied on. All zero with VAT off. */
  vatChecks: ClientVatChecks;
}

export interface ClientVatChecks {
  /** Billed costs since VAT started that do not say how VAT works on the client's bill. */
  undecided: number;
  /** Payments nobody has checked, whose VAT changes what is owed or the margin. */
  unchecked: number;
  /** Costs passed on with no VAT whose VAT is marked as reclaimed, which HMRC does not allow. */
  reclaimed: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function genId() {
  return crypto.randomUUID();
}

const amountOrNull = (value: string | null) => (value === null ? null : Number(value));

function append<Value>(map: Map<string, Value[]>, key: string, value: Value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** What a payment needs checked, once the client's costs are known to charge VAT or not. */
function countVatChecks(
  startDate: string | null,
  costs: readonly (FrontedPayment & { date: string })[],
  income: readonly TaggedPayment[],
  hasVatChoice: boolean,
): ClientVatChecks {
  if (!startDate) return { undecided: 0, unchecked: 0, reclaimed: 0 };
  const billed = costs
    .filter((cost) => cost.rebillMode === "fixed" || (cost.rebillMode === "at_cost" && !isAllRefund(cost)))
    .map(withoutRefund);
  const atCost = (mode: "none" | "plus") =>
    billed.filter(({ rebillMode, vat }) => rebillMode === "at_cost" && vat?.vatMode === mode);
  return {
    undecided: billed.filter(({ date, vat }) => date >= startDate && !vat?.vatMode).length,
    unchecked: atCost("plus").filter(({ vatPaid }) => vatPaid == null).length +
      (hasVatChoice ? income.filter(({ vatAmount }) => vatAmount == null).length : 0),
    reclaimed: atCost("none").filter(({ vatPaid }) => Number(vatPaid) > 0).length,
  };
}

/** Only an invoice you sent has a client: its project's, or its own when it is on no project. Join `projects` to read it. */
export const invoiceClientId = sql<string | null>`case when ${invoices.direction} = 'sent' then coalesce(${projects.clientId}, ${invoices.clientId}) end`;

/** What was paid back to clients for credit notes you sent, oldest first. */
const loadRefunds = (workspaceId: string) =>
  db
    .select({
      creditId: invoices.id,
      amount: invoices.amount,
      vat: invoices.vatAmount,
      paymentId: transactions.id,
      matched: invoicePayments.amount,
      date: transactions.date,
      paid: transactions.amount,
      fee: transactions.feeAmount,
      vatPaid: transactions.vatAmount,
    })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .innerJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
    .where(and(
      eq(invoicePayments.workspaceId, workspaceId),
      eq(invoices.direction, "sent"),
      isNotNull(invoices.creditsInvoiceId),
    ))
    .orderBy(asc(transactions.date), asc(transactions.id));

type Refunds = Awaited<ReturnType<typeof loadRefunds>>;

/** What each payment paid back, by payment. */
function refundedParts(rows: Refunds): Map<string, RefundedPart> {
  const payments = new Map(rows.map((row) => [row.paymentId, row]));
  const parts = new Map<string, { amount: number; vat: number }>();
  for (const matches of Map.groupBy(rows, (row) => row.creditId).values()) {
    const [{ amount, vat }] = matches;
    const credit = {
      amount: toMinorUnits(amount),
      vat: toMinorUnits(vat),
      payments: matches.map(({ paymentId, matched }) => ({ id: paymentId, amount: toMinorUnits(matched) })),
    };
    for (const share of invoiceShares(credit, payments)) {
      const part = parts.get(share.id) ?? { amount: 0, vat: 0 };
      parts.set(share.id, { amount: part.amount + share.amount, vat: part.vat + share.vat });
    }
  }
  return new Map([...parts].map(([id, part]) => {
    const { paid, fee, vatPaid } = payments.get(id)!;
    // A transfer fee is never on a credit note, and it is not the client's to pay either.
    const isAll = part.amount >= toMinorUnits(paid) - toMinorUnits(fee ?? 0);
    return [id, isAll
      ? { amount: Number(paid), vat: Number(vatPaid ?? 0) }
      : { amount: fromMinorUnits(part.amount), vat: fromMinorUnits(part.vat) }];
  }));
}

/**
 * The credit notes you sent, by client, and what each payment paid back for one. What a
 * client owes does not depend on how VAT is counted, so this does not either.
 */
async function loadCredits(workspaceId: string) {
  const reduced = alias(invoices, "reduced");
  const [notes, refunds] = await Promise.all([
    db
      .select({
        id: invoices.id,
        clientId: invoiceClientId,
        number: invoices.number,
        invoiceNumber: reduced.number,
        date: invoices.issueDate,
        amount: invoices.amount,
        vat: invoices.vatAmount,
        billedCosts: invoices.billedCostsAmount,
      })
      .from(invoices)
      .innerJoin(reduced, eq(reduced.id, invoices.creditsInvoiceId))
      .leftJoin(projects, eq(projects.id, invoices.projectId))
      .where(and(eq(invoices.workspaceId, workspaceId), eq(invoices.direction, "sent")))
      .orderBy(asc(invoices.issueDate), asc(invoices.createdAt), asc(invoices.id)),
    loadRefunds(workspaceId),
  ]);
  const refundsOf = Map.groupBy(refunds, ({ creditId }) => creditId);
  const byClient = new Map<string, ClientCredit[]>();
  for (const { clientId, amount, vat, billedCosts, ...note } of notes) {
    if (!clientId) continue;
    append(byClient, clientId, {
      ...note,
      amount: Number(amount),
      vat: Number(vat),
      billedCosts: amountOrNull(billedCosts),
      refunds: (refundsOf.get(note.id) ?? []).map(({ paymentId, date, matched }) => (
        { paymentId, date, amount: Number(matched) }
      )),
    });
  }
  return { byClient, refunds: refundedParts(refunds) };
}

/**
 * Add each credit note to a statement, and each refund of one, which puts back what it
 * took off. Returns the refund lines by payment. A refund from before its credit note
 * waits for it, so nobody is asked for money they were just given. A line that holds only
 * part of a credit note or a refund says so, because the rest is for work that is not here.
 */
function creditEntries(credits: readonly ClientCredit[], entries: ClientStatementRawEntry[], currency: string) {
  const paidBack = new Map<string, ClientStatementRawEntry[]>();
  const partOf = (part: number, whole: number) =>
    `${formatStatementCurrency(part, currency)} of ${formatStatementCurrency(whole, currency)}`;
  for (const credit of credits) {
    if (!credit.billedCosts) continue;
    const line = { category: null, fronted: 0, charge: 0, payment: 0 };
    entries.push({
      ...line,
      id: `credit:${credit.id}`,
      date: credit.date,
      description: `Credit note ${credit.number}`,
      kind: "credit_note",
      credit: credit.billedCosts,
      // How the VAT divides is not known when only part of it is for these costs.
      vat: credit.billedCosts === credit.amount ? credit.vat : null,
      note: `${credit.billedCosts < credit.amount ? `${partOf(credit.billedCosts, credit.amount)}, ` : ""}invoice ${credit.invoiceNumber}`,
    });
    for (const { paymentId, date, amount } of refundsOffTotal(credit)) {
      const paid = credit.refunds.find((refund) => refund.paymentId === paymentId)!.amount;
      const entry: ClientStatementRawEntry = {
        ...line,
        id: `refund:${credit.id}:${paymentId}`,
        date: date < credit.date ? credit.date : date,
        description: `Refund for credit note ${credit.number}`,
        kind: "refund",
        refund: amount,
        note: amount < paid ? `${partOf(amount, paid)} paid back` : null,
      };
      entries.push(entry);
      append(paidBack, paymentId, entry);
    }
  }
  return paidBack;
}

/** Put what was paid out on the refund's own line, and say whether there is one on that day. */
function foldIntoRefund(paidBack: ReadonlyMap<string, ClientStatementRawEntry[]>, paymentId: string, date: string, amount: number) {
  const entry = paidBack.get(paymentId)?.find((row) => row.date === date);
  if (entry) entry.fronted = amount;
  return entry !== undefined;
}

// ─── Service functions ───────────────────────────────────────────────────────

/** List clients in a workspace, optionally only active ones. */
export async function list(workspaceId: string, isActive?: boolean) {
  workspaceIdSchema.parse(workspaceId);

  const conditions = [eq(clients.workspaceId, workspaceId)];
  if (isActive !== undefined) conditions.push(eq(clients.isActive, isActive));

  return db
    .select()
    .from(clients)
    .where(and(...conditions))
    .orderBy(clients.name);
}

/** Fetch a single client (null if not found or wrong workspace). */
export async function getById(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const [row] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}

/**
 * Every client in the workspace with its recovery position.
 *
 * Four queries rather than one join: a client can have costs, tagged expenses
 * and tagged income independently, and joining all three at once multiplies the
 * rows against each other. The rollup is assembled in memory instead, which is
 * also where the arithmetic is unit-tested (`lib/rebill.ts`).
 */
export async function listWithRollups(
  workspaceId: string,
  isActive?: boolean,
): Promise<ClientWithRollup[]> {
  const rows = await list(workspaceId, isActive);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);

  const [paymentRows, serviceRows, transactionRows, allSettlementRows, [workspace], { byClient: credits, refunds }] = await Promise.all([
    // Costs actually paid on a client's behalf (Recurring money settled by Transactions).
    db
      .select({
        occurrenceId: recurringMoneyOccurrences.id,
        transactionId: transactions.id,
        clientId: recurringMoneyOccurrences.clientId,
        amountPaid: transactions.amount,
        rebillMode: recurringMoneyOccurrences.rebillMode,
        rebillAmount: recurringMoneyOccurrences.rebillAmount,
        vatMode: recurringMoneyOccurrences.rebillVatMode,
        vatRateBasisPoints: recurringMoneyOccurrences.rebillVatRateBasisPoints,
        vatPaid: transactions.vatAmount,
        date: transactions.date,
      })
      .from(recurringMoneySettlements)
      .innerJoin(
        recurringMoneyOccurrences,
        eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id),
      )
      .innerJoin(transactions, eq(recurringMoneySettlements.transactionId, transactions.id))
      .where(
        and(
          eq(recurringMoneyOccurrences.workspaceId, workspaceId),
          inArray(recurringMoneyOccurrences.clientId, ids),
        ),
      ),
    // The standing commitment, for "what this client costs me per month".
    //
    // The count covers every cycle, but only monthly rows are summed into a
    // monthly figure — the same guard `getMonthlyTotal` applies. Without it a
    // yearly renewal would be reported as if it were charged every month.
    db
      .select({
        id: recurringOutgoings.id,
        clientId: recurringOutgoings.clientId,
        amount: recurringOutgoings.amount,
        frequency: recurringOutgoings.frequency,
        isActive: recurringOutgoings.isActive,
        startDate: recurringOutgoings.startDate,
        endDate: recurringOutgoings.endDate,
      })
      .from(recurringOutgoings)
      .where(
        and(
          eq(recurringOutgoings.workspaceId, workspaceId),
          eq(recurringOutgoings.isActive, true),
          inArray(recurringOutgoings.clientId, ids),
        ),
      ),
    // One-off money tagged straight to a client.
    db
      .select({
        id: transactions.id,
        clientId: transactions.clientId,
        type: transactions.type,
        amount: transactions.amount,
        vatAmount: transactions.vatAmount,
        vatMode: transactions.rebillVatMode,
        vatRateBasisPoints: transactions.rebillVatRateBasisPoints,
        date: transactions.date,
      })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.clientId, ids))),
    // Every transaction that settles any recurring occurrence in this workspace,
    // including occurrences detached to "My own cost", so they are governed by
    // their occurrence's rebill snapshot instead of being counted as standalone
    // tagged expenses.
    db
      .select({ transactionId: recurringMoneySettlements.transactionId })
      .from(recurringMoneySettlements)
      .where(eq(recurringMoneySettlements.workspaceId, workspaceId)),
    db
      .select({ vatStartDate: workspaces.vatStartDate })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId)),
    loadCredits(workspaceId),
  ]);

  // Group settlements by occurrence so a split-settled bill counts its fixed
  // rebill charge once per occurrence instead of once per settlement row. At cost
  // each payment is billed by itself, because its VAT is worked out on its own.
  const fixedByOccurrence = new Map<string, FrontedPayment>();
  const payments = new Map<string, FrontedPayment[]>();
  const costs = new Map<string, (FrontedPayment & { date: string })[]>();
  for (const { clientId, occurrenceId, transactionId, amountPaid, rebillAmount, vatPaid, vatMode, vatRateBasisPoints, date, ...row } of paymentRows) {
    if (!clientId) continue;
    const payment: FrontedPayment = {
      amountPaid: Number(amountPaid),
      rebillMode: row.rebillMode as RebillMode,
      rebillAmount: amountOrNull(rebillAmount),
      vatPaid: amountOrNull(vatPaid),
      vat: { vatMode, vatRateBasisPoints },
      refunded: refunds.get(transactionId),
    };
    append(costs, clientId, { ...payment, date });
    const existing = fixedByOccurrence.get(occurrenceId);
    if (existing) {
      existing.amountPaid += payment.amountPaid;
      existing.vatPaid = (existing.vatPaid ?? 0) + (payment.vatPaid ?? 0);
      continue;
    }
    if (payment.rebillMode === "fixed") fixedByOccurrence.set(occurrenceId, payment);
    append(payments, clientId, payment);
  }

  const settledTransactionIds = new Set(allSettlementRows.map((row) => row.transactionId));

  const taggedExpenses = new Map<string, TaggedPayment[]>();
  const taggedIncome = new Map<string, TaggedPayment[]>();
  for (const row of transactionRows) {
    if (!row.clientId) continue;
    // Only skip settled expense transactions: recurring income schedules cannot
    // carry a clientId, so income tagged to a client must always count toward
    // Received even when it settles a recurring income occurrence.
    if (row.type === "expense" && settledTransactionIds.has(row.id)) continue;
    // `giving` is not a client relationship; it is deliberately ignored rather
    // than folded into either side.
    const target =
      row.type === "income" ? taggedIncome : row.type === "expense" ? taggedExpenses : null;
    if (!target) continue;
    const payment: TaggedPayment = {
      amount: Number(row.amount),
      vatAmount: amountOrNull(row.vatAmount),
      vat: { vatMode: row.vatMode, vatRateBasisPoints: row.vatRateBasisPoints },
      refunded: refunds.get(row.id),
    };
    append(target, row.clientId, payment);
    if (row.type === "expense") {
      append(costs, row.clientId, {
        amountPaid: payment.amount, rebillMode: "at_cost", rebillAmount: null,
        vatPaid: payment.vatAmount, vat: payment.vat, refunded: payment.refunded, date: row.date,
      });
    }
  }

  const today = getCurrentUtcDate();
  const activeServiceRows = serviceRows.filter(
    (row): row is typeof row & { clientId: string } =>
      row.clientId !== null &&
      isScheduleActiveOnDate(
        { isActive: row.isActive, startDate: row.startDate, endDate: row.endDate },
        today,
      ),
  );
  const amountChangesBySchedule = await loadAmountChangesBySchedule(
    workspaceId,
    activeServiceRows.map((row) => row.id),
  );
  const services = new Map<string, { count: number; monthly: number }>();
  for (const row of activeServiceRows) {
    const entry = services.get(row.clientId) ?? { count: 0, monthly: 0 };
    entry.count += 1;
    if (row.frequency === "monthly") {
      const effectiveAmount = resolveEffectiveAmount(
        Number(row.amount),
        amountChangesBySchedule.get(row.id) ?? [],
        today,
      );
      entry.monthly += effectiveAmount;
    }
    services.set(row.clientId, entry);
  }

  return rows.map((row) => {
    const service = services.get(row.id);
    const income = taggedIncome.get(row.id) ?? [];
    const rollup = rollUpClient({
      payments: payments.get(row.id) ?? [],
      taggedExpenses: taggedExpenses.get(row.id) ?? [],
      taggedIncome: income,
      credits: credits.get(row.id),
    });
    return {
      id: row.id,
      name: row.name,
      contactEmail: row.contactEmail,
      notes: row.notes,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      serviceCount: service?.count ?? 0,
      monthlyFronted: service?.monthly ?? 0,
      ...rollup,
      vatChecks: countVatChecks(workspace?.vatStartDate ?? null, costs.get(row.id) ?? [], income, rollup.hasVatChoice),
    };
  });
}

/** One client with its recovery position. Throws if not found / unauthorized. */
export async function getWithRollup(
  workspaceId: string,
  id: string,
): Promise<ClientWithRollup> {
  idSchema.parse(id);
  const all = await listWithRollups(workspaceId);
  const found = all.find((row) => row.id === id);
  if (!found) throw new Error("Client not found or unauthorized");
  return found;
}

/** The credit notes you sent a client, oldest first. */
export async function listCredits(workspaceId: string, id: string): Promise<ClientCredit[]> {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  return (await loadCredits(workspaceId)).byClient.get(id) ?? [];
}

/**
 * Build a full reconciliation statement for a single person/client, applying
 * the exact same recovery rules as `listWithRollups` so PDF totals always
 * reconcile with the on-screen People page.
 */
export async function getStatementData(
  workspaceId: string,
  id: string,
  range?: { from?: string | null; to?: string | null },
): Promise<ClientStatement> {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);

  const [client, workspaceRow] = await Promise.all([
    getById(workspaceId, id),
    db
      .select({ name: workspaces.name, currency: workspaces.currency, vatStartDate: workspaces.vatStartDate })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .then((r) => r[0]),
  ]);

  if (!client || !workspaceRow) {
    throw new Error("Client not found or unauthorized");
  }

  const [settlementRows, serviceRows, taggedRows, allSettlementRows, { byClient, refunds }] = await Promise.all([
    db
      .select({
        occurrenceId: recurringMoneyOccurrences.id,
        transactionId: transactions.id,
        rebillMode: recurringMoneyOccurrences.rebillMode,
        rebillAmount: recurringMoneyOccurrences.rebillAmount,
        vatMode: recurringMoneyOccurrences.rebillVatMode,
        vatRateBasisPoints: recurringMoneyOccurrences.rebillVatRateBasisPoints,
        vatPaid: transactions.vatAmount,
        scheduleName: recurringOutgoings.name,
        scheduleCategory: recurringOutgoings.category,
        amountPaid: transactions.amount,
        txDate: transactions.date,
        txNotes: transactions.notes,
      })
      .from(recurringMoneySettlements)
      .innerJoin(
        recurringMoneyOccurrences,
        eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id),
      )
      .innerJoin(
        recurringOutgoings,
        eq(recurringMoneyOccurrences.recurringMoneyId, recurringOutgoings.id),
      )
      .innerJoin(transactions, eq(recurringMoneySettlements.transactionId, transactions.id))
      .where(
        and(
          eq(recurringMoneyOccurrences.workspaceId, workspaceId),
          eq(recurringMoneyOccurrences.clientId, id),
        ),
      ),
    db
      .select({
        id: recurringOutgoings.id,
        name: recurringOutgoings.name,
        amount: recurringOutgoings.amount,
        dayOfMonth: recurringOutgoings.dayOfMonth,
        frequency: recurringOutgoings.frequency,
        rebillMode: recurringOutgoings.rebillMode,
        rebillAmount: recurringOutgoings.rebillAmount,
        vatMode: recurringOutgoings.rebillVatMode,
        vatRateBasisPoints: recurringOutgoings.rebillVatRateBasisPoints,
        isActive: recurringOutgoings.isActive,
        startDate: recurringOutgoings.startDate,
        endDate: recurringOutgoings.endDate,
      })
      .from(recurringOutgoings)
      .where(
        and(
          eq(recurringOutgoings.workspaceId, workspaceId),
          eq(recurringOutgoings.clientId, id),
          eq(recurringOutgoings.type, "expense"),
        ),
      ),
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        type: transactions.type,
        category: transactions.category,
        amount: transactions.amount,
        vatAmount: transactions.vatAmount,
        vatMode: transactions.rebillVatMode,
        vatRateBasisPoints: transactions.rebillVatRateBasisPoints,
        notes: transactions.notes,
      })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.clientId, id))),
    db
      .select({ transactionId: recurringMoneySettlements.transactionId })
      .from(recurringMoneySettlements)
      .where(eq(recurringMoneySettlements.workspaceId, workspaceId)),
    loadCredits(workspaceId),
  ]);

  const today = getCurrentUtcDate();
  const activeServiceRows = serviceRows.filter((row) =>
    isScheduleActiveOnDate(
      { isActive: row.isActive, startDate: row.startDate, endDate: row.endDate },
      today,
    ),
  );
  const amountChangesBySchedule = await loadAmountChangesBySchedule(
    workspaceId,
    activeServiceRows.map((row) => row.id),
  );

  const services: ClientStatementService[] = activeServiceRows.map((row) => {
    const mode = row.rebillMode as RebillMode;
    const effectiveAmount = resolveEffectiveAmount(
      Number(row.amount),
      amountChangesBySchedule.get(row.id) ?? [],
      today,
    );
    const vat = { vatMode: row.vatMode, vatRateBasisPoints: row.vatRateBasisPoints };
    return {
      name: row.name,
      amount: effectiveAmount,
      dayOfMonth: row.dayOfMonth,
      rebillMode: mode,
      expectedPerCycle: expectedPerCycle(mode, effectiveAmount, amountOrNull(row.rebillAmount), vat),
      vat,
    };
  });

  // Fixed-price occurrences carry one charge per occurrence regardless of split
  // settlements, so group those by occurrenceId. For at_cost / bundled / none,
  // emit one ledger row per settlement so installments keep their actual
  // transaction dates across statement date-range boundaries.
  const entries: ClientStatementRawEntry[] = [];
  // Money paid back shows once, on the line that puts it back on what they owe.
  const paidBack = creditEntries(byClient.get(id) ?? [], entries, workspaceRow.currency);
  const fixedOccurrences = new Map<
    string,
    {
      date: string;
      name: string;
      category: string | null;
      amountPaid: number;
      bill: Bill;
    }
  >();
  for (const row of settlementRows) {
    const mode = row.rebillMode as RebillMode;
    const paid = Number(row.amountPaid);
    const refunded = refunds.get(row.transactionId);
    const isRefund = mode === "at_cost" && isAllRefund({ amountPaid: paid, refunded });
    const bill = billFor({
      refunded,
      amountPaid: paid,
      rebillMode: mode,
      rebillAmount: amountOrNull(row.rebillAmount),
      vatPaid: amountOrNull(row.vatPaid),
      vat: { vatMode: row.vatMode, vatRateBasisPoints: row.vatRateBasisPoints },
    });
    if (mode === "fixed") {
      const existing = fixedOccurrences.get(row.occurrenceId);
      if (existing) {
        existing.amountPaid += paid;
        if (row.txDate > existing.date) {
          existing.date = row.txDate;
        }
      } else {
        fixedOccurrences.set(row.occurrenceId, {
          date: row.txDate,
          name: row.scheduleName,
          category: row.scheduleCategory,
          amountPaid: paid,
          bill,
        });
      }
    } else if (!isRefund || !foldIntoRefund(paidBack, row.transactionId, row.txDate, paid)) {
      entries.push({
        id: `settle:${row.occurrenceId}:${row.transactionId}`,
        date: row.txDate,
        description: row.scheduleName,
        category: row.scheduleCategory,
        kind: "recurring_charge",
        fronted: paid,
        charge: bill.total,
        vat: isRefund ? null : bill.vat,
        payment: 0,
        note: mode === "bundled" ? "Bundled" : isRefund ? "Refund" : null,
      });
    }
  }

  for (const [occurrenceId, occ] of fixedOccurrences.entries()) {
    entries.push({
      id: `occ:${occurrenceId}`,
      date: occ.date,
      description: occ.name,
      category: occ.category,
      kind: "recurring_charge",
      fronted: occ.amountPaid,
      charge: occ.bill.total,
      vat: occ.bill.vat,
      payment: 0,
      note: "Fixed",
    });
  }

  const settledTransactionIds = new Set(allSettlementRows.map((row) => row.transactionId));
  for (const tx of taggedRows) {
    if (tx.type === "expense" && settledTransactionIds.has(tx.id)) continue;
    if (tx.type === "expense") {
      const amount = Number(tx.amount);
      const refunded = refunds.get(tx.id);
      const isRefund = isAllRefund({ amountPaid: amount, refunded });
      if (isRefund && foldIntoRefund(paidBack, tx.id, tx.date, amount)) continue;
      const bill = billFor({
        refunded,
        amountPaid: amount,
        rebillMode: "at_cost",
        rebillAmount: null,
        vatPaid: amountOrNull(tx.vatAmount),
        vat: { vatMode: tx.vatMode, vatRateBasisPoints: tx.vatRateBasisPoints },
      });
      entries.push({
        id: `tx:${tx.id}`,
        date: tx.date,
        description: tx.notes?.trim() || tx.category || "Expense",
        category: tx.category,
        kind: "tagged_expense",
        fronted: amount,
        charge: bill.total,
        vat: isRefund ? null : bill.vat,
        payment: 0,
        note: isRefund ? "Refund" : tx.notes?.trim() ? tx.category : null,
      });
    } else if (tx.type === "income") {
      const amount = Number(tx.amount);
      const trimmedNotes = tx.notes?.trim();
      entries.push({
        id: `tx:${tx.id}`,
        date: tx.date,
        description: trimmedNotes
          ? trimmedNotes
          : tx.category
            ? `Payment received (${tx.category})`
            : "Payment received",
        category: tx.category,
        kind: "payment",
        fronted: 0,
        charge: 0,
        payment: amount,
        note: trimmedNotes && tx.category ? tx.category : null,
      });
    }
  }

  return buildClientStatement({
    client: {
      name: client.name,
      contactEmail: client.contactEmail,
      notes: client.notes,
    },
    workspaceName: workspaceRow.name,
    currency: workspaceRow.currency,
    vatOn: workspaceRow.vatStartDate !== null,
    generatedAt: today,
    from: range?.from ?? null,
    to: range?.to ?? null,
    services,
    entries,
  });
}

/** Create a new client. */
export async function create(workspaceId: string, input: CreateInput) {
  workspaceIdSchema.parse(workspaceId);
  const valid = clientCreateSchema.parse(input);
  const userId = await ownerUserId(workspaceId);
  const now = new Date();

  const [row] = await db
    .insert(clients)
    .values({
      id: genId(),
      userId,
      workspaceId,
      name: valid.name,
      contactEmail: valid.contactEmail ?? null,
      notes: valid.notes ?? null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row;
}

/** Partial update. Throws if not found / unauthorized. */
export async function update(workspaceId: string, id: string, input: UpdateInput) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const valid = clientUpdateSchema.parse(input);

  const existing = await getById(workspaceId, id);
  if (!existing) throw new Error("Client not found or unauthorized");

  const [row] = await db
    .update(clients)
    .set({
      ...(valid.name !== undefined && { name: valid.name }),
      ...(valid.contactEmail !== undefined && { contactEmail: valid.contactEmail ?? null }),
      ...(valid.notes !== undefined && { notes: valid.notes ?? null }),
      ...(valid.isActive !== undefined && { isActive: valid.isActive }),
      updatedAt: new Date(),
    })
    .where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)))
    .returning();
  return row;
}

/**
 * Start the question of what these credit notes are for again. The answer names costs in
 * one client's total, so it says nothing about another's. Needs the workspace ledger locked.
 */
export async function forgetBilledCosts(tx: LedgerTransaction, workspaceId: string, which: SQL) {
  await tx
    .update(invoices)
    .set({ billedCostsAmount: null, updatedAt: new Date() })
    .where(and(
      eq(invoices.workspaceId, workspaceId),
      isNotNull(invoices.billedCostsAmount),
      inArray(invoices.id, tx
        .select({ id: invoices.id })
        .from(invoices)
        .leftJoin(projects, eq(projects.id, invoices.projectId))
        .where(and(eq(invoices.workspaceId, workspaceId), which))),
    ));
}

/**
 * Delete a client, leaving their money in the ledger. Invoices stay too, because their
 * VAT is still owed, and only lose the link.
 *
 * The foreign keys are ON DELETE SET NULL, so costs and transactions survive
 * and only lose the attribution. But `chk_recurring_outgoings_rebill_client`
 * forbids a rebill mode without a client, and the FK would strand exactly that
 * combination — so the modes are reset to `none` first, in the same
 * transaction. Deleting without this step fails on the check constraint.
 */
export async function remove(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);

  const existing = await getById(workspaceId, id);
  if (!existing) throw new Error("Client not found or unauthorized");

  await db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    await forgetBilledCosts(tx, workspaceId, eq(invoiceClientId, id));
    // A client-only import rule has no remaining action once its client is
    // deleted. Disable it before the FK clears the attribution.
    await tx
      .update(transactionRules)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(transactionRules.workspaceId, workspaceId),
          eq(transactionRules.clientId, id),
          sql`${transactionRules.category} is null`,
          sql`jsonb_array_length(${transactionRules.tags}) = 0`,
          eq(transactionRules.markReviewed, false),
        ),
      );

    await tx
      .update(recurringOutgoings)
      .set({
        rebillMode: "none",
        rebillAmount: null,
        rebillVatMode: null,
        rebillVatRateBasisPoints: null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(recurringOutgoings.workspaceId, workspaceId), eq(recurringOutgoings.clientId, id)),
      );

    await tx
      .update(transactions)
      .set({ rebillVatMode: null, rebillVatRateBasisPoints: null, updatedAt: new Date() })
      .where(
        and(
          eq(transactions.workspaceId, workspaceId),
          eq(transactions.clientId, id),
          isNotNull(transactions.rebillVatMode),
        ),
      );

    await tx.delete(clients).where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)));
  });
}

/**
 * Confirm a client belongs to this workspace.
 *
 * Used wherever a client id arrives from a request body, so a valid id from
 * another workspace cannot be attached to this one's money.
 */
export async function assertInWorkspace(
  workspaceId: string,
  clientId: string,
  executor: LedgerReader = db,
): Promise<void> {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(clientId);
  const [row] = await executor
    .select({ id: clients.id })
    .from(clients)
    .where(
      and(
        eq(clients.id, clientId),
        eq(clients.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!row) throw new Error("Client not found or unauthorized");
}
