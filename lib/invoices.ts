import {
  type InvoiceDirection,
  invoicedParts,
  invoiceLeft,
  type InvoiceShare,
  invoiceShares,
  matchPayments,
  refundDue,
  resizeMatch,
  settleVat,
  type VatBooks,
  vatCounted,
  type VatInvoice,
  vatLeft,
  type VatPayment,
  type VatPiece,
  uninvoiced,
  type VatQuarterDates,
  vatShare,
} from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { type MatchedPart, NOWHERE, type PaymentPart, paymentParts, type PaymentPlace, samePlace } from "@sika/core/payment-parts";
import { type ProjectProfit, projectProfit } from "@/lib/project-profit";
import { type ClientBalance, clientBalance, type ClientCredit, sumCredits } from "@/lib/rebill";
import { formatCurrency } from "@/lib/utils";
import { VatError } from "@/lib/vat";
import type {
  ApiClient,
  ApiDoubleCount,
  ApiInvoice,
  ApiInvoicePayment,
  ApiProject,
  ApiProjectPayment,
  ApiVatPiece,
} from "@/types";

/**
 * What the server and the screens both work out from invoices. The arithmetic is in
 * @sika/core/invoices, so that a form can show what saving will do.
 */

/** Carries a sentence written for the user. */
export class InvoiceError extends VatError {}

const pounds = (minor: number) => formatCurrency(fromMinorUnits(minor), "GBP");

/**
 * Where an invoice belongs, which is where money on it counts. Null when that is not
 * known: it is on neither a project nor a client, a supplier's does not say what it was for,
 * or it is a credit note for a project's sale, because money paid back to a client is a cost
 * there and a credit note does not say which.
 */
export function invoicePlace(
  invoice: Pick<ApiInvoice, "direction" | "credits_invoice_id" | "project_id" | "cost_id" | "client_id">,
): PaymentPlace | null {
  const { direction, credits_invoice_id: credits, project_id: projectId, cost_id: costId, client_id: clientId } = invoice;
  if (!projectId) return direction === "sent" && clientId ? { ...NOWHERE, clientId } : null;
  const known = direction === "received" ? costId !== null : credits === null;
  return known ? { ...NOWHERE, projectId, costId } : null;
}

/** What it takes to name an invoice or a credit note. */
export type InvoiceRef = Pick<ApiInvoice, "credits_invoice_id" | "number">;

export const invoiceName = (invoice: InvoiceRef) =>
  `${invoice.credits_invoice_id ? "Credit note" : "Invoice"} ${invoice.number}`;

/** "invoice 1042", "invoices 1042 and 1043", or "invoice 1042 and credit note CN-7". */
export function invoiceList(rows: readonly InvoiceRef[]) {
  const list = (name: string, some: readonly InvoiceRef[]) => {
    const numbers = some.map(({ number }) => number);
    const last = numbers.pop();
    if (last === undefined) return [];
    return numbers.length > 0 ? `${name}s ${numbers.join(", ")} and ${last}` : `${name} ${last}`;
  };
  return [
    list("invoice", rows.filter((row) => !row.credits_invoice_id)),
    list("credit note", rows.filter((row) => row.credits_invoice_id)),
  ].flat().join(" and ");
}

/** What to do before changing a payment that is on these. */
export function takeOffFirst(rows: readonly InvoiceRef[]) {
  const credits = rows.filter((row) => row.credits_invoice_id).length;
  if (credits > 0 && credits < rows.length) return "Take it off them first";
  return `Take it off the ${credits > 0 ? "credit note" : "invoice"}${rows.length > 1 ? "s" : ""} first`;
}

/** The invoices a payment is on, oldest first, from a list that is newest first. */
export const invoicesOn = (invoices: readonly ApiInvoice[], paymentId: string) =>
  invoices.filter(({ payments }) => payments.some(({ id }) => id === paymentId)).reverse();

export const sameName = (left: string | null, right: string | null) =>
  !!left && !!right && left.trim().toLowerCase() === right.trim().toLowerCase();

// ─── To and from the arithmetic ──────────────────────────────────────────────

/** The part of a payment that can go towards an invoice. A transfer fee never does. */
export const payable = (payment: Pick<ApiInvoicePayment, "amount" | "fee_amount">) =>
  toMinorUnits(payment.amount) - toMinorUnits(payment.fee_amount ?? 0);

export const vatPayment = (
  payment: Pick<ApiInvoicePayment, "id" | "type" | "amount" | "fee_amount" | "vat_amount" | "date"> & Partial<Pick<ApiInvoicePayment, "is_refund">>,
): VatPayment => ({
  id: payment.id,
  type: payment.type === "income" ? "income" : "expense",
  amount: payable(payment),
  vat: payment.vat_amount === null ? null : toMinorUnits(payment.vat_amount),
  date: payment.date,
  isRefund: payment.is_refund,
});

/**
 * The day an invoice counts. On a credit note it can be the day someone typed for a refund,
 * which only stands in until a refund is matched. Any part with none then counts on its own date.
 */
export const vatDateOf = (invoice: ApiInvoice) =>
  invoice.credits_invoice_id && invoice.payments.length > 0 ? invoice.issue_date : invoice.vat_date;

export const vatInvoice = (invoice: ApiInvoice): VatInvoice => ({
  id: invoice.id,
  direction: invoice.direction,
  credits: invoice.credits_invoice_id,
  amount: toMinorUnits(invoice.amount),
  vat: toMinorUnits(invoice.vat_amount),
  vatDate: vatDateOf(invoice),
  payments: invoice.payments.map(({ id, matched }) => ({ id, amount: toMinorUnits(matched) })),
});

/** The invoices, every payment on them, and any others given. */
export function invoiceBooks(invoices: readonly ApiInvoice[], others: readonly Parameters<typeof vatPayment>[0][] = []): VatBooks {
  const payments = new Map([...invoices.flatMap((invoice) => invoice.payments), ...others].map((row) => [row.id, row]));
  return { payments: [...payments.values()].map(vatPayment), invoices: invoices.map(vatInvoice) };
}

/** An invoice's figures in pence: what is on it, what is left, and the VAT in each payment. */
export function invoiceFigures(invoice: ApiInvoice, invoices: readonly ApiInvoice[]) {
  const own = vatInvoice(invoice);
  const reducedId = invoice.credits_invoice_id ?? invoice.id;
  const related = invoices.filter((row) => row.id === reducedId || row.credits_invoice_id === reducedId);
  const payments = new Map([invoice, ...related].flatMap((row) => row.payments).map((payment) => [payment.id, payment]));
  const shares: InvoiceShare[] = invoiceShares(own, payments);
  const all = related.map(vatInvoice);
  const left = invoiceLeft(own, all);
  const reduced = all.find(({ id }) => id === reducedId);
  const due = reduced ? refundDue(reduced, all) : 0;
  return {
    shares,
    paid: shares.reduce((sum, { amount }) => sum + amount, 0),
    left,
    /** The VAT in what is left. */
    vatLeft: vatLeft(own, all, payments),
    /** What was paid beyond the invoice after its credit notes. On a credit note, the part it could refund. */
    refundDue: invoice.credits_invoice_id ? Math.min(due, left) : due,
  };
}

/** What credit notes could still take off an invoice, in pence. */
export function creditable(invoice: ApiInvoice, invoices: readonly ApiInvoice[], exceptId?: string) {
  const credits = invoices.filter((row) => row.credits_invoice_id === invoice.id && row.id !== exceptId);
  const rest = (value: "amount" | "vat_amount") =>
    credits.reduce((sum, row) => sum - toMinorUnits(row[value]), toMinorUnits(invoice[value]));
  return { amount: rest("amount"), vat: rest("vat_amount") };
}

/** Why credit notes cannot take this much off an invoice, or null when they can. Works in pence. */
export function creditProblem(
  { amount, vat }: { amount: number; vat: number },
  most: ReturnType<typeof creditable>,
): { field: "total" | "vat"; text: string } | null {
  if (most.amount <= 0) return { field: "total", text: "Credit notes already cover this invoice in full" };
  if (amount > most.amount) {
    return {
      field: "total",
      text: `Credit notes cannot come to more than the invoice. The most left to credit is ${pounds(most.amount)}`,
    };
  }
  if (vat > most.vat) {
    return {
      field: "vat",
      text: `Credit notes cannot take off more VAT than the invoice has. The most left is ${pounds(most.vat)}`,
    };
  }
  const beforeVat = most.amount - most.vat;
  if (amount - vat <= beforeVat) return null;
  return {
    field: "vat",
    text: `Only ${pounds(beforeVat)} before VAT is left to credit, so at least ${pounds(amount - beforeVat)} of this has to be VAT`,
  };
}

/** Why a credit note cannot change what a client owes yet, and what to do about it. */
export const noClientReason = (invoice: Pick<ApiInvoice, "number" | "project_name">, singular = "client") =>
  invoice.project_name
    ? `What the ${singular} owes will not change, because ${invoice.project_name} has no ${singular}. To link one, choose the ${singular} on the project.`
    : `What the ${singular} owes will not change, because invoice ${invoice.number} is not linked to a ${singular}. To link one, open the invoice and choose Change.`;

/** What a credit note does to its client's total, for as much of it as is for costs billed to them. */
export type CreditEffect = Pick<ClientCredit, "amount" | "billedCosts" | "refunds">;

export const creditEffect = (credit: ApiInvoice): CreditEffect => ({
  amount: credit.amount,
  billedCosts: credit.billed_costs_amount,
  refunds: credit.payments.map(({ id, date, matched }) => ({ paymentId: id, date, amount: matched })),
});

/** What a client owes now, and once a credit note is saved. */
export function previewClientBalance(
  client: Pick<ApiClient, "expected_recovery" | "credited" | "refunded" | "received">,
  /** What the credit note does now, when it is already recorded. */
  saved: CreditEffect | null,
  next: CreditEffect,
): { now: ClientBalance; next: ClientBalance } {
  const now = { expected: client.expected_recovery, credited: client.credited, refunded: client.refunded, received: client.received };
  const [was, will] = [sumCredits(saved ? [saved] : []), sumCredits([next])];
  return {
    now: clientBalance(now),
    next: clientBalance({
      ...now,
      credited: now.credited - was.credited + will.credited,
      refunded: now.refunded - was.refunded + will.refunded,
    }),
  };
}

function sixMonthsAfter(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + 6, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + 5, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/**
 * VAT reclaimed on the unpaid part of a supplier's invoice more than six months after its
 * date, in pence. HMRC normally wants it back until the supplier is paid. No figure uses it.
 */
export function vatToRepay(invoice: ApiInvoice, invoices: readonly ApiInvoice[], today: string): number {
  if (invoice.direction === "sent" || invoice.credits_invoice_id) return 0;
  if (invoice.vat_date > today || today <= sixMonthsAfter(invoice.issue_date)) return 0;
  const net = creditable(invoice, invoices);
  if (net.amount <= 0) return 0;
  // Credit notes can have a VAT rate of their own, so the unpaid part takes its share of what they leave.
  return vatShare(Math.min(invoiceFigures(invoice, invoices).left, net.amount), net);
}

// ─── What a form is about to do ──────────────────────────────────────────────

export interface InvoicePreview {
  /** How much more VAT there is to set aside. */
  owed: number;
  /** Still to pay on the invoice. */
  left: number;
  /** The part of the chosen payments that no invoice covers. */
  spare: number;
  /** How much of each payment is on the invoice afterwards. One chosen once it is full does not get on it. */
  matched: ReadonlyMap<string, number>;
  /** The VAT in each payment afterwards, by payment. */
  vat: ReadonlyMap<string, number | null>;
  after: VatBooks;
}

/** What saving an invoice with these payments on it changes, in pence. */
export function previewInvoice(
  invoice: VatInvoice,
  paymentIds: readonly string[],
  { invoices, payments, startDate, amounts }: {
    invoices: readonly ApiInvoice[];
    /** Every payment that could go on it. */
    payments: readonly ApiInvoicePayment[];
    startDate: string;
    /** How much of a payment to put on it, when that is not as much as fits. */
    amounts?: ReadonlyMap<string, number>;
  },
): InvoicePreview {
  const before = invoiceBooks(invoices, payments);
  const saved = { ...before, invoices: [...before.invoices.filter(({ id }) => id !== invoice.id), invoice] };
  const after = matchPayments({ ...saved, payments: settleVat(before, saved) }, invoice.id, paymentIds, amounts);
  return describeChange(before, after, invoice.id, paymentIds, startDate);
}

/** What changing how much of a payment is on an invoice does, in pence. */
export function previewResize(
  invoiceId: string,
  paymentId: string,
  amount: number,
  { invoices, startDate }: { invoices: readonly ApiInvoice[]; startDate: string },
): InvoicePreview {
  const before = invoiceBooks(invoices);
  return describeChange(before, resizeMatch(before, invoiceId, paymentId, amount), invoiceId, [paymentId], startDate);
}

function describeChange(
  before: VatBooks,
  after: VatBooks,
  invoiceId: string,
  paymentIds: readonly string[],
  startDate: string,
): InvoicePreview {
  const invoice = after.invoices.find(({ id }) => id === invoiceId)!;
  const parts = invoicedParts(after);
  const chosen = after.payments.filter(({ id }) => paymentIds.includes(id));
  return {
    matched: new Map(invoice.payments.map(({ id, amount }) => [id, amount])),
    owed: vatCounted(after, "invoices", startDate) - vatCounted(before, "invoices", startDate),
    left: invoiceLeft(invoice, after.invoices),
    spare: chosen.reduce((sum, payment) => sum + uninvoiced(payment, parts.get(payment.id)).amount, 0),
    vat: new Map(after.payments.map(({ id, vat }) => [id, vat])),
    after,
  };
}

/** The invoice a form is about, and where money on it will count. */
export interface InvoiceTarget {
  id: string;
  place: PaymentPlace | null;
}

/** Where each part of a payment counts once a form is saved, in pence. */
export function partsAfter(
  payment: ApiInvoicePayment,
  { after }: Pick<InvoicePreview, "after">,
  target: InvoiceTarget,
  invoices: readonly ApiInvoice[],
): PaymentPart[] {
  const payments = new Map(after.payments.map((row) => [row.id, row]));
  const matches = after.invoices.flatMap((invoice): MatchedPart[] => {
    if (!invoice.payments.some(({ id }) => id === payment.id)) return [];
    const share = invoiceShares(invoice, payments).find(({ id }) => id === payment.id)!;
    const saved = invoices.find(({ id }) => id === invoice.id);
    const stays = saved ? invoicePlace(saved) : null;
    // A part already on the form's invoice only moves when the invoice does.
    const moves = invoice.id === target.id && !samePlace(stays ?? NOWHERE, target.place ?? NOWHERE);
    const follows = saved?.payments.find(({ id }) => id === payment.id)?.counts_here === false;
    const place = moves ? target.place : follows ? null : stays;
    return [{ invoiceId: invoice.id, amount: share.amount, vat: share.vat, place }];
  });
  return paymentParts({
    amount: toMinorUnits(payment.amount),
    fee: toMinorUnits(payment.fee_amount ?? 0),
    vat: payments.get(payment.id)?.vat ?? null,
    original: null,
    place: { projectId: payment.project_id, costId: payment.project_cost_id, clientId: payment.client_id },
  }, matches);
}

/** Says what each part of a payment will be for, when saving leaves it with more than one. */
export function partsNote(
  payment: ApiInvoicePayment,
  preview: Pick<InvoicePreview, "after">,
  target: InvoiceTarget & { name: string | null },
  invoices: readonly ApiInvoice[],
): string | null {
  const parts = partsAfter(payment, preview, target, invoices);
  if (parts.length < 2) return null;
  const words = parts.map(({ place: { projectId, clientId }, amount }) => {
    if (!projectId && !clientId) return `${pounds(amount)} for no project or client yet`;
    const isTarget = projectId ? projectId === target.place?.projectId : clientId === target.place?.clientId;
    const name = isTarget ? target.name
      : projectId ? invoices.find((row) => row.project_id === projectId)?.project_name
      : clientId === payment.client_id ? payment.client_name
      : invoices.find((row) => row.client_id === clientId)?.client_name;
    return `${pounds(amount)} for ${name ?? "another project"}`;
  });
  const loose = parts.some(({ place }) => !place.projectId && !place.clientId);
  return `The payment of ${pounds(toMinorUnits(payment.amount))} then counts as ${new Intl.ListFormat("en-GB").format(words)}.${
    loose ? " Match the rest to its own invoice when you have one." : ""}`;
}

/** What one payment holds once it is on these invoices, in pence. An amount left out is as much as fits. */
export function previewSplit(
  payment: ApiInvoicePayment,
  rows: readonly { invoiceId: string; amount?: number }[],
  invoices: readonly ApiInvoice[],
) {
  let books = invoiceBooks(invoices, [payment]);
  const matched = new Map<string, number>();
  const asked = rows.filter(({ amount }) => amount !== undefined);
  for (const { invoiceId, amount } of [...asked, ...rows.filter((row) => row.amount === undefined)]) {
    books = matchPayments(books, invoiceId, [payment.id], amount === undefined ? undefined : new Map([[payment.id, amount]]));
    const { payments } = books.invoices.find(({ id }) => id === invoiceId)!;
    matched.set(invoiceId, payments.find(({ id }) => id === payment.id)?.amount ?? 0);
  }
  const own = books.payments.find(({ id }) => id === payment.id)!;
  const payments = new Map(books.payments.map((row) => [row.id, row]));
  const already = invoices.filter((invoice) => invoice.payments.some(({ id }) => id === payment.id))
    .flatMap(({ id }) => invoiceShares(books.invoices.find((row) => row.id === id)!, payments))
    .reduce((sum, share) => sum + (share.id === payment.id ? share.vat : 0), 0);
  return { matched, vat: own.vat === null ? null : own.vat - already, spare: uninvoiced(own, invoicedParts(books).get(payment.id)).amount };
}

/** A payment recorded exactly where an invoice belongs on its project, so likely to be for it. */
export const isRecordedFor = (
  payment: Pick<ApiInvoicePayment, "project_id" | "project_cost_id">,
  invoice: Pick<ApiInvoice, "project_id" | "cost_id">,
) => invoice.project_id !== null && payment.project_id === invoice.project_id && payment.project_cost_id === invoice.cost_id;

/** An amount someone typed, in pence. What is not money counts as nothing. */
export const typedPence = (typed: string) => (Number(typed) > 0 ? toMinorUnits(Number(typed).toFixed(2)) : 0);

/** The amounts typed for these payments, in pence. The rest go on as far as they fit. */
export const typedAmounts = (typed: Readonly<Record<string, string>>, payments: readonly { id: string }[]) =>
  new Map(payments.filter(({ id }) => typed[id] !== undefined).map(({ id }) => [id, typedPence(typed[id])]));

/** Why a typed amount cannot go on an invoice that takes this much of it, or undefined when it can. */
export function amountProblem(typed: string | undefined, matched: number): string | undefined {
  if (typed === undefined || (matched > 0 && typedPence(typed) === matched)) return undefined;
  if (typedPence(typed) === 0) return "Enter an amount.";
  return matched > 0 ? `The most that fits is ${pounds(matched)}.` : "There is nothing left to put on it.";
}

/** A project's payments once an invoice has these on it, with the part of each that then counts there. */
export function projectWithPayments(
  project: ApiProject,
  preview: Pick<InvoicePreview, "after">,
  joining: readonly ApiInvoicePayment[],
  target: InvoiceTarget,
  invoices: readonly ApiInvoice[],
): ApiProject {
  const known = new Map([...(invoices.find(({ id }) => id === target.id)?.payments ?? []), ...joining].map((row) => [row.id, row]));
  const changed = (preview.after.invoices.find(({ id }) => id === target.id)?.payments ?? [])
    .flatMap(({ id }) => known.get(id) ?? []);
  const parts = changed.flatMap((payment) => {
    const was = project.payments.find(({ id }) => id === payment.id);
    return partsAfter(payment, preview, target, invoices)
      .filter(({ place }) => place.projectId === project.id)
      .map((part): ApiProjectPayment => {
        const amount = fromMinorUnits(part.amount);
        const original = was?.amount === amount ? was : null;
        return {
          id: payment.id, type: payment.type, cost_id: part.place.costId, amount, whole_amount: payment.amount,
          own_amount: fromMinorUnits(part.own),
          original_currency: original?.original_currency ?? null, original_amount: original?.original_amount ?? null,
          fee_amount: payment.fee_amount === null ? null : fromMinorUnits(part.fee),
          vat_amount: part.vat === null ? null : fromMinorUnits(part.vat),
          vat_settlement: false, date: payment.date, payee: payment.payee, category: payment.category,
          notes: was?.notes ?? null, status: was?.status ?? "cleared", is_refund: payment.is_refund,
        };
      });
  });
  return { ...project, payments: [...parts, ...project.payments.filter(({ id }) => !changed.some((payment) => payment.id === id))] };
}

/** Invoices less credit notes on one side of a project, in pence. */
export const invoicedSoFar = (
  invoices: readonly ApiInvoice[],
  place: { projectId: string; direction: InvoiceDirection; costId: string | null },
) => invoices
  .filter((invoice) => invoice.project_id === place.projectId && invoice.direction === place.direction
    && invoice.cost_id === place.costId)
  .reduce((sum, invoice) => sum + toMinorUnits(invoice.amount) * (invoice.credits_invoice_id ? -1 : 1), 0);

/** Unpaid invoices that a payment on this project and cost may be for, oldest first. */
export const unpaidInvoices = (
  invoices: readonly ApiInvoice[],
  place: { projectId: string; direction: InvoiceDirection; costId: string | null },
) => openInvoices(invoices)
  .filter(({ invoice }) => !invoice.credits_invoice_id && invoice.project_id === place.projectId && invoice.direction === place.direction
    && invoice.cost_id === place.costId)
  .map(({ invoice, left }) => ({ invoice, left }));

/** "October to December 2026". */
export function quarterName({ end }: Pick<VatQuarterDates, "end">): string {
  const last = new Date(`${end}T00:00:00Z`);
  const first = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - 2, 1));
  const month = (date: Date) => date.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const year = first.getUTCFullYear() === last.getUTCFullYear() ? "" : ` ${first.getUTCFullYear()}`;
  return `${month(first)}${year} to ${month(last)} ${last.getUTCFullYear()}`;
}

// ─── Which payment belongs to which invoice ──────────────────────────────────

const moneyIn = (invoice: Pick<ApiInvoice, "direction" | "credits_invoice_id">) =>
  (invoice.direction === "sent") === (invoice.credits_invoice_id === null);

/** Sent invoices take money in and received ones take money out. For credit notes it is the other way round. */
export const invoicePaymentType = (invoice: Pick<ApiInvoice, "direction" | "credits_invoice_id">) =>
  moneyIn(invoice) ? "income" as const : "expense" as const;

/** Whether a payment is on the invoice's own project and cost. */
const sharesPlace = (payment: ApiInvoicePayment, invoice: ApiInvoice) =>
  invoice.project_id !== null && payment.project_id === invoice.project_id && (invoice.direction === "sent"
    ? payment.project_cost_id === null
    : invoice.cost_id !== null && payment.project_cost_id === invoice.cost_id);

/**
 * Whether a payment that is on no project came from, or went to, the name on the invoice.
 * A refund to a client can be on the project too, as a cost the credit note does not name.
 */
const sharesName = (payment: ApiInvoicePayment, invoice: ApiInvoice) =>
  (payment.project_id === null || (invoice.credits_invoice_id !== null && payment.project_id === invoice.project_id))
    && sameName(payment.payee, invoice.party);

interface OpenInvoice {
  invoice: ApiInvoice;
  left: number;
  /** The VAT in what is left. */
  vat: number;
}

/** Invoices not paid in full, and credit notes not refunded in full, oldest first. */
function openInvoices(invoices: readonly ApiInvoice[]): OpenInvoice[] {
  return invoices
    .map((invoice) => {
      const { left, vatLeft: vat } = invoiceFigures(invoice, invoices);
      return { invoice, left, vat };
    })
    .filter(({ left }) => left > 0)
    .sort((one, other) => one.invoice.issue_date.localeCompare(other.invoice.issue_date)
      || one.invoice.number.localeCompare(other.invoice.number, undefined, { numeric: true }));
}

/** The invoice that asks for exactly this much, or else the oldest. */
const likeliest = (open: OpenInvoice[], amount: number): OpenInvoice | undefined =>
  open.find(({ left }) => left === amount) ?? open[0];

/** Whether a payment could be on it. Many credit notes never have a refund, so one has to be for exactly what is left. */
const couldTake = ({ invoice, left }: OpenInvoice, payment: ApiInvoicePayment, spare: number) =>
  invoicePaymentType(invoice) === payment.type
    && (invoice.credits_invoice_id !== null || !payment.is_refund)
    && !invoice.payments.some(({ id }) => id === payment.id)
    && (invoice.credits_invoice_id === null || left === spare);

/** An invoice or credit note each payment may be for, by payment. */
export function suggestInvoices(invoices: readonly ApiInvoice[], payments: readonly ApiInvoicePayment[]) {
  const open = openInvoices(invoices);
  const parts = invoicedParts(invoiceBooks(invoices));
  return new Map(payments.flatMap((payment) => {
    const spare = uninvoiced(vatPayment(payment), parts.get(payment.id)).amount;
    const fits = open.filter((item) => couldTake(item, payment, spare)
      && (sharesPlace(payment, item.invoice) || sharesName(payment, item.invoice)));
    const found = likeliest(fits, spare);
    return found ? [[payment.id, found.invoice] as const] : [];
  }));
}

interface Suspect {
  payment: ApiInvoicePayment;
  vat: number;
}

/**
 * Unpaid invoices and credit notes beside payments that look like theirs, whose VAT then
 * counts twice.
 * A payment on no project is only a coincidence of name, so it has to be for exactly
 * what is left too.
 */
export function doubleCounts(
  invoices: readonly ApiInvoice[],
  payments: readonly ApiInvoicePayment[],
  startDate: string,
): ApiDoubleCount[] {
  const open = openInvoices(invoices).filter(({ vat }) => vat > 0);
  const parts = invoicedParts(invoiceBooks(invoices));
  const found = new Map<OpenInvoice, Suspect[]>();
  for (const payment of payments) {
    const spare = uninvoiced(vatPayment(payment), parts.get(payment.id));
    if (!spare.vat) continue;
    const fits = open.filter((item) => couldTake(item, payment, spare.amount));
    const match = likeliest(fits.filter(({ invoice, left }) =>
      // The opening amount holds both.
      (vatDateOf(invoice) >= startDate || payment.date >= startDate)
      && (sharesPlace(payment, invoice) || (sharesName(payment, invoice) && left === spare.amount))), spare.amount);
    if (match) found.set(match, [...(found.get(match) ?? []), { payment, vat: spare.vat }]);
  }
  return open.flatMap((item) => {
    const own = found.get(item);
    if (!own) return [];
    const sum = (value: (row: Suspect) => number) => own.reduce((total, row) => total + value(row), 0);
    return [{
      invoice_id: item.invoice.id,
      vat: fromMinorUnits(Math.min(item.vat, sum(({ vat }) => vat))),
      payments: own.length,
      amount: fromMinorUnits(sum(({ payment }) => toMinorUnits(payment.amount))),
      payee: own[0].payment.payee || item.invoice.party,
      date: own.map(({ payment }) => payment.date).sort().at(-1)!,
    }];
  });
}

// ─── The VAT page ────────────────────────────────────────────────────────────

/** VAT in the plans of projects that no invoice and no payment holds yet, in pence. */
export function vatNotCounted(projects: readonly ApiProject[], invoices: readonly ApiInvoice[]) {
  const shares = Map.groupBy(
    invoices.flatMap((invoice) => invoiceFigures(invoice, invoices).shares.map(({ id, vat }) => (
      { id, vat, invoice, hasPlace: invoice.payments.find((payment) => payment.id === id)!.counts_here }
    ))),
    ({ id }) => id,
  );
  const vatOf = (matches: readonly { vat: number }[]) => matches.reduce((sum, { vat }) => sum + vat, 0);
  let sales = 0;
  let costs = 0;
  for (const project of projects) {
    const profit: ProjectProfit = projectProfit(project);
    const counted = (direction: ApiInvoice["direction"], costId: string | null) => {
      const isHere = (invoice: ApiInvoice) =>
        invoice.project_id === project.id && invoice.direction === direction && invoice.cost_id === costId;
      // The VAT in the part of a payment here that no invoice here holds. It can hold some from an
      // invoice that does not say where it counts, such as a refund, whose credit note belongs to the sale.
      const besides = (payment: ApiProjectPayment) => {
        const matches = (shares.get(payment.id) ?? [])
          .filter(({ invoice, hasPlace }) => (hasPlace ? isHere(invoice) : payment.own_amount > 0));
        return payment.vat_amount === null
          ? vatOf(matches.filter(({ invoice }) => !isHere(invoice)))
          : toMinorUnits(payment.vat_amount) - vatOf(matches.filter(({ invoice }) => isHere(invoice)));
      };
      return invoices
        .filter(isHere)
        .reduce((sum, { vat_amount, credits_invoice_id }) => sum + toMinorUnits(vat_amount) * (credits_invoice_id ? -1 : 1), 0)
      + project.payments
        .filter((payment) => payment.cost_id === costId)
        .reduce((sum, payment) => sum
          + besides(payment) * (invoicePaymentType({ direction, credits_invoice_id: null }) === payment.type ? 1 : -1), 0);
    };
    // What is due already leaves out the VAT in payments, so that is added back before taking off what counted.
    if (profit.due.vat > 0) sales += Math.max(0, profit.due.vat + profit.received.vat - counted("sent", null));
    for (const { cost, left, paid } of profit.groups.flatMap(({ rows }) => rows)) {
      if (left.vat > 0) costs += Math.max(0, left.vat + paid.vat - counted("received", cost.id));
    }
  }
  return { sales, costs };
}

/** A piece of VAT with the names to show it by. */
export function describePiece(
  piece: VatPiece,
  invoices: ReadonlyMap<string, ApiInvoice>,
  payments: ReadonlyMap<string, Pick<ApiInvoicePayment, "payee" | "category" | "is_refund">>,
): ApiVatPiece {
  const invoice = piece.invoiceId === null ? null : invoices.get(piece.invoiceId)!;
  const payment = piece.paymentId === null ? null : payments.get(piece.paymentId)!;
  return {
    date: piece.date,
    owed: fromMinorUnits(piece.owed),
    source: piece.source === "credit" && payment ? "refund" : piece.source,
    name: invoice?.party ?? (payment!.payee || payment!.category),
    invoice_id: invoice?.id ?? null,
    invoice_number: invoice?.number ?? null,
    is_refund: payment?.is_refund ?? false,
    other_day: invoice !== null && payment === null && vatDateOf(invoice) !== invoice.issue_date,
  };
}
