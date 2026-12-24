import {
  type InvoiceDirection,
  invoicedParts,
  invoiceLeft,
  type InvoiceShare,
  invoiceShares,
  matchPayments,
  settleVat,
  type VatBooks,
  vatCounted,
  type VatInvoice,
  type VatPayment,
  type VatPiece,
  uninvoiced,
  type VatQuarterDates,
} from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { type ProjectProfit, projectProfit } from "@/lib/project-profit";
import { VatError } from "@/lib/vat";
import type {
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

export const invoiceName = (invoice: Pick<ApiInvoice, "credits_invoice_id" | "number">) =>
  `${invoice.credits_invoice_id ? "Credit note" : "Invoice"} ${invoice.number}`;

/** "invoice 1042", or "invoices 1042 and 1043". */
export function invoiceList(numbers: readonly string[]) {
  const last = numbers.at(-1);
  return numbers.length > 1 ? `invoices ${numbers.slice(0, -1).join(", ")} and ${last}` : `invoice ${last}`;
}

/** The numbers of the invoices a payment is on, oldest first, from a list that is newest first. */
export const numbersOn = (invoices: readonly ApiInvoice[], paymentId: string) =>
  invoices.filter(({ payments }) => payments.some(({ id }) => id === paymentId)).map(({ number }) => number).reverse();

export const sameName = (left: string | null, right: string | null) =>
  !!left && !!right && left.trim().toLowerCase() === right.trim().toLowerCase();

// ─── To and from the arithmetic ──────────────────────────────────────────────

/** The part of a payment that can go towards an invoice. A transfer fee never does. */
export const payable = (payment: Pick<ApiInvoicePayment, "amount" | "fee_amount">) =>
  toMinorUnits(payment.amount) - toMinorUnits(payment.fee_amount ?? 0);

export const vatPayment = (
  payment: Pick<ApiInvoicePayment, "id" | "type" | "amount" | "fee_amount" | "vat_amount" | "date">,
): VatPayment => ({
  id: payment.id,
  type: payment.type === "income" ? "income" : "expense",
  amount: payable(payment),
  vat: payment.vat_amount === null ? null : toMinorUnits(payment.vat_amount),
  date: payment.date,
});

export const vatInvoice = (invoice: ApiInvoice): VatInvoice => ({
  id: invoice.id,
  direction: invoice.direction,
  credits: invoice.credits_invoice_id,
  amount: toMinorUnits(invoice.amount),
  vat: toMinorUnits(invoice.vat_amount),
  vatDate: invoice.vat_date,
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
  const shares: InvoiceShare[] = invoiceShares(own, new Map(invoice.payments.map((payment) => [payment.id, payment])));
  const related = invoices.filter((row) => row.id === invoice.id || row.credits_invoice_id === invoice.id);
  return {
    shares,
    paid: shares.reduce((sum, { amount }) => sum + amount, 0),
    left: invoiceLeft(own, related.map(vatInvoice)),
  };
}

// ─── What a form is about to do ──────────────────────────────────────────────

export interface InvoicePreview {
  /** How much more VAT there is to set aside. */
  owed: number;
  /** Still to pay on the invoice. */
  left: number;
  /** The part of the chosen payments that no invoice covers. */
  spare: number;
  /** The payments on the invoice afterwards. One chosen once it is full does not get on it. */
  matched: ReadonlySet<string>;
  /** The VAT in each payment afterwards, by payment. */
  vat: ReadonlyMap<string, number | null>;
}

/** What saving an invoice with these payments on it changes, in pence. */
export function previewInvoice(
  invoice: VatInvoice,
  paymentIds: readonly string[],
  { invoices, payments, startDate }: {
    invoices: readonly ApiInvoice[];
    /** Every payment that could go on it. */
    payments: readonly ApiInvoicePayment[];
    startDate: string;
  },
): InvoicePreview {
  const before = invoiceBooks(invoices, payments);
  const saved = { ...before, invoices: [...before.invoices.filter(({ id }) => id !== invoice.id), invoice] };
  const after = matchPayments({ ...saved, payments: settleVat(before, saved) }, invoice.id, paymentIds);
  const parts = invoicedParts(after);
  const chosen = after.payments.filter(({ id }) => paymentIds.includes(id));
  const { payments: onIt } = after.invoices.find(({ id }) => id === invoice.id)!;
  return {
    matched: new Set(onIt.map(({ id }) => id)),
    owed: vatCounted(after, "invoices", startDate) - vatCounted(before, "invoices", startDate),
    left: invoiceLeft(after.invoices.find(({ id }) => id === invoice.id)!, after.invoices),
    spare: chosen.reduce((sum, payment) => sum + uninvoiced(payment, parts.get(payment.id)).amount, 0),
    vat: new Map(after.payments.map(({ id, vat }) => [id, vat])),
  };
}

/** A project's payments once an invoice has put these on it and given them their VAT. */
export function projectWithPayments(
  project: ApiProject,
  { matched, vat }: Pick<InvoicePreview, "matched" | "vat">,
  joining: readonly ApiInvoicePayment[],
  costId: string | null,
): ApiProject {
  const joined = joining.filter(({ id, project_id }) => project_id === null && matched.has(id)).map((payment): ApiProjectPayment => ({
    ...payment, cost_id: costId, original_currency: null, original_amount: null, vat_settlement: false, notes: null,
    status: "cleared",
  }));
  return {
    ...project,
    payments: [...joined, ...project.payments].map((payment) => {
      const minor = vat.get(payment.id);
      return minor == null ? payment : { ...payment, vat_amount: fromMinorUnits(minor) };
    }),
  };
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
  .filter(({ invoice }) => invoice.project_id === place.projectId && invoice.direction === place.direction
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

/** Whether a payment that is on no project came from, or went to, the name on the invoice. */
const sharesName = (payment: ApiInvoicePayment, invoice: ApiInvoice) =>
  payment.project_id === null && sameName(payment.payee, invoice.party);

interface OpenInvoice {
  invoice: ApiInvoice;
  left: number;
  /** The VAT in what is left. */
  vat: number;
}

function openInvoices(invoices: readonly ApiInvoice[]): OpenInvoice[] {
  return invoices
    .filter((invoice) => invoice.credits_invoice_id === null)
    .map((invoice) => {
      const { left, shares } = invoiceFigures(invoice, invoices);
      return { invoice, left, vat: toMinorUnits(invoice.vat_amount) - shares.reduce((sum, { vat }) => sum + vat, 0) };
    })
    .filter(({ left }) => left > 0)
    .sort((one, other) => one.invoice.issue_date.localeCompare(other.invoice.issue_date)
      || one.invoice.number.localeCompare(other.invoice.number, undefined, { numeric: true }));
}

/** The invoice that asks for exactly this much, or else the oldest. */
const likeliest = (open: OpenInvoice[], amount: number): OpenInvoice | undefined =>
  open.find(({ left }) => left === amount) ?? open[0];

/** An unpaid invoice each payment may be for, by payment. */
export function suggestInvoices(invoices: readonly ApiInvoice[], payments: readonly ApiInvoicePayment[]) {
  const open = openInvoices(invoices);
  const parts = invoicedParts(invoiceBooks(invoices));
  return new Map(payments.flatMap((payment) => {
    const fits = open.filter(({ invoice }) => invoicePaymentType(invoice) === payment.type
      && !invoice.payments.some(({ id }) => id === payment.id)
      && (sharesPlace(payment, invoice) || sharesName(payment, invoice)));
    const found = likeliest(fits, uninvoiced(vatPayment(payment), parts.get(payment.id)).amount);
    return found ? [[payment.id, found.invoice] as const] : [];
  }));
}

interface Suspect {
  payment: ApiInvoicePayment;
  vat: number;
}

/**
 * Unpaid invoices beside payments that look like theirs, whose VAT then counts twice.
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
    const match = likeliest(open.filter(({ invoice, left }) => invoicePaymentType(invoice) === payment.type
      && !invoice.payments.some(({ id }) => id === payment.id)
      // The opening amount holds both.
      && (invoice.vat_date >= startDate || payment.date >= startDate)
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
  const parts = invoicedParts(invoiceBooks(invoices));
  const onProject = Map.groupBy(invoices, (invoice) => invoice.project_id);
  let sales = 0;
  let costs = 0;
  for (const project of projects) {
    const profit: ProjectProfit = projectProfit(project);
    const counted = (direction: ApiInvoice["direction"], costId: string | null) =>
      (onProject.get(project.id) ?? [])
        .filter((invoice) => invoice.direction === direction && invoice.cost_id === costId)
        .reduce((sum, { vat_amount, credits_invoice_id }) => sum + toMinorUnits(vat_amount) * (credits_invoice_id ? -1 : 1), 0)
      + project.payments
        .filter((payment) => payment.cost_id === costId)
        .reduce((sum, payment) => sum + (uninvoiced(vatPayment(payment), parts.get(payment.id)).vat ?? 0)
          * (invoicePaymentType({ direction, credits_invoice_id: null }) === payment.type ? 1 : -1), 0);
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
  payments: ReadonlyMap<string, Pick<ApiInvoicePayment, "payee" | "category">>,
): ApiVatPiece {
  const invoice = piece.invoiceId === null ? null : invoices.get(piece.invoiceId)!;
  const payment = piece.paymentId === null ? null : payments.get(piece.paymentId)!;
  return {
    date: piece.date,
    owed: fromMinorUnits(piece.owed),
    source: piece.source,
    name: invoice?.party ?? (payment!.payee || payment!.category),
    invoice_id: invoice?.id ?? null,
    invoice_number: invoice?.number ?? null,
    other_day: invoice !== null && piece.source !== "early" && invoice.vat_date !== invoice.issue_date,
  };
}
