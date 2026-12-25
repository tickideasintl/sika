/**
 * When each piece of VAT counts, from invoices and payments. Works in pence, with
 * dates as YYYY-MM-DD.
 *
 * Counting by invoice:
 *   - A sent invoice counts on its VAT date, except the VAT in money received before
 *     then, which counts the day it arrived.
 *   - A received invoice counts on its VAT date, whenever it is paid, because VAT is
 *     reclaimed with the invoice in hand.
 *   - A credit note takes its VAT off the day each refund on it moved. Any part with no
 *     refund comes off on its own VAT date.
 *   - A payment counts on its own date only for the part that is on no invoice.
 *
 * Counting by payment ignores invoices.
 */

import { countedAmount, countsAs } from "./refunds";

export type VatBasis = "invoices" | "payments";
export type InvoiceDirection = "sent" | "received";

/** A payment to or from HMRC is never one of these. */
export interface VatPayment {
  id: string;
  type: "income" | "expense";
  /** Without its transfer fee, which no invoice covers. */
  amount: number;
  /** Null when nobody has checked. */
  vat: number | null;
  date: string;
  /** Money back from a supplier, or paid back to a client. Its VAT comes off costs or sales. */
  isRefund?: boolean;
}

export interface VatInvoice {
  id: string;
  direction: InvoiceDirection;
  /** The invoice a credit note reduces. Its own payments are then refunds. */
  credits: string | null;
  amount: number;
  vat: number;
  vatDate: string;
  payments: { id: string; amount: number }[];
}

export interface VatBooks {
  payments: VatPayment[];
  invoices: VatInvoice[];
}

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const total = <Row>(rows: readonly Row[], value: (row: Row) => number) =>
  rows.reduce((sum, row) => sum + value(row), 0);
const byId = <Row extends { id: string }>(rows: readonly Row[]) => new Map(rows.map((row) => [row.id, row]));

/** The VAT in part of an invoice, rounded half up. */
export function vatShare(part: number, { amount, vat }: Pick<VatInvoice, "amount" | "vat">): number {
  const two = BigInt(2);
  return Number((two * BigInt(part) * BigInt(vat) + BigInt(amount)) / (two * BigInt(amount)));
}

export interface InvoiceShare {
  /** The payment. */
  id: string;
  amount: number;
  vat: number;
  date: string;
}

/** The VAT in each payment on an invoice, oldest first. Rounding the running total makes the parts add up exactly. */
export function invoiceShares(
  invoice: Pick<VatInvoice, "amount" | "vat" | "payments">,
  payments: ReadonlyMap<string, Pick<VatPayment, "date">>,
): InvoiceShare[] {
  let paid = 0;
  let counted = 0;
  return invoice.payments
    .map((row) => ({ ...row, date: payments.get(row.id)!.date }))
    .sort((left, right) => compare(left.date, right.date) || compare(left.id, right.id))
    .map((row) => {
      paid += row.amount;
      const vat = vatShare(paid, invoice) - counted;
      counted += vat;
      return { ...row, vat };
    });
}

const paidOn = (invoice: VatInvoice) => total(invoice.payments, ({ amount }) => amount);

/** What is still to pay on an invoice after its credit notes, or still to refund on a credit note. */
export function invoiceLeft(invoice: VatInvoice, invoices: readonly VatInvoice[]): number {
  const credits = invoice.credits ? [] : invoices.filter(({ credits: id }) => id === invoice.id);
  return Math.max(0, invoice.amount - paidOn(invoice) - total(credits, ({ amount }) => amount) + total(credits, paidOn));
}

/** What an invoice has been paid beyond what it asks for after its credit notes, so it has to go back. */
export function refundDue(invoice: VatInvoice, invoices: readonly VatInvoice[]): number {
  const credits = invoices.filter(({ credits: id }) => id === invoice.id);
  return Math.max(0, paidOn(invoice) + total(credits, ({ amount }) => amount) - total(credits, paidOn) - invoice.amount);
}

/** The VAT in what is still to pay on an invoice, or still to refund on a credit note. */
export function vatLeft(
  invoice: VatInvoice,
  invoices: readonly VatInvoice[],
  payments: ReadonlyMap<string, Pick<VatPayment, "date">>,
): number {
  if (invoiceLeft(invoice, invoices) === 0) return 0;
  const paid = (row: VatInvoice) => total(invoiceShares(row, payments), ({ vat }) => vat);
  const credits = invoices.filter(({ credits: id }) => id === invoice.id);
  return Math.max(0, invoice.vat - paid(invoice) - total(credits, ({ vat }) => vat) + total(credits, paid));
}

/** What invoices cover of each payment on one, by payment. */
export function invoicedParts({ payments, invoices }: VatBooks): Map<string, { amount: number; vat: number }> {
  const known = byId(payments);
  const parts = new Map<string, { amount: number; vat: number }>();
  for (const invoice of invoices) {
    for (const { id, amount, vat } of invoiceShares(invoice, known)) {
      const part = parts.get(id) ?? { amount: 0, vat: 0 };
      parts.set(id, { amount: part.amount + amount, vat: part.vat + vat });
    }
  }
  return parts;
}

/** The part of a payment that is on no invoice. Its VAT is null while nobody has checked it. */
export function uninvoiced(
  payment: Pick<VatPayment, "amount" | "vat">,
  invoiced: { amount: number; vat: number } | undefined,
): { amount: number; vat: number | null } {
  if (!invoiced) return { amount: payment.amount, vat: payment.vat };
  const amount = payment.amount - invoiced.amount;
  if (amount <= 0) return { amount: 0, vat: 0 };
  return { amount, vat: payment.vat === null ? null : Math.max(0, payment.vat - invoiced.vat) };
}

// ─── Matching ────────────────────────────────────────────────────────────────

/**
 * Payments with the VAT they hold once their invoices, or what is on them, have
 * changed. A payment wholly on invoices takes its VAT from them. Otherwise it keeps
 * what was recorded, moved by any change in the invoices it was already on. Changing
 * how much of it is on one leaves that VAT in the payment, as taking it off does.
 */
export function settleVat(before: VatBooks, after: VatBooks): VatPayment[] {
  const shares = ({ payments, invoices }: VatBooks) => {
    const known = byId(payments);
    return new Map(invoices.flatMap((invoice) =>
      invoiceShares(invoice, known).map((share) => [`${invoice.id} ${share.id}`, share] as const)));
  };
  const was = shares(before);
  const now = shares(after);
  const parts = invoicedParts(after);
  const moved = new Map<string, number>();
  for (const [key, share] of now) {
    const old = was.get(key);
    if (old?.amount === share.amount) moved.set(share.id, (moved.get(share.id) ?? 0) + share.vat - old.vat);
  }
  return after.payments.map((payment) => {
    const part = parts.get(payment.id);
    if (!part) return payment;
    const rest = payment.amount - part.amount;
    if (rest <= 0) return { ...payment, vat: part.vat };
    if (payment.vat === null) return payment;
    return { ...payment, vat: Math.min(part.vat + rest, Math.max(part.vat, payment.vat + (moved.get(payment.id) ?? 0))) };
  });
}

/**
 * Put payments on an invoice, oldest first, each up to what is left of both. Those with
 * an amount of their own come first and take no more than it.
 */
export function matchPayments(
  books: VatBooks,
  invoiceId: string,
  paymentIds: readonly string[],
  amounts: ReadonlyMap<string, number> = new Map(),
): VatBooks {
  const parts = invoicedParts(books);
  const invoice = books.invoices.find(({ id }) => id === invoiceId)!;
  let left = invoiceLeft(invoice, books.invoices);
  const added: VatInvoice["payments"] = [];
  const chosen = books.payments
    .filter(({ id }) => paymentIds.includes(id) && !invoice.payments.some((row) => row.id === id))
    .sort((one, other) => Number(amounts.has(other.id)) - Number(amounts.has(one.id))
      || compare(one.date, other.date) || compare(one.id, other.id));
  for (const payment of chosen) {
    const spare = uninvoiced(payment, parts.get(payment.id)).amount;
    const amount = Math.min(left, spare, amounts.get(payment.id) ?? spare);
    if (amount <= 0) continue;
    added.push({ id: payment.id, amount });
    left -= amount;
  }
  const after = {
    payments: books.payments,
    invoices: books.invoices.map((row) =>
      row.id === invoiceId ? { ...row, payments: [...row.payments, ...added] } : row),
  };
  return { ...after, payments: settleVat(books, after) };
}

/**
 * Change how much of a payment is on an invoice, up to what fits. It can always go down,
 * even while a later credit note leaves the invoice overpaid.
 */
export function resizeMatch(books: VatBooks, invoiceId: string, paymentId: string, amount: number): VatBooks {
  const withRows = (change: (rows: VatInvoice["payments"]) => VatInvoice["payments"]) => ({
    ...books,
    invoices: books.invoices.map((row) => (row.id === invoiceId ? { ...row, payments: change(row.payments) } : row)),
  });
  const amountIn = ({ invoices }: VatBooks) =>
    invoices.find(({ id }) => id === invoiceId)!.payments.find(({ id }) => id === paymentId)?.amount ?? 0;
  const without = withRows((rows) => rows.filter(({ id }) => id !== paymentId));
  const most = Math.max(amountIn(books), amountIn(matchPayments(without, invoiceId, [paymentId])));
  const after = withRows((rows) => rows.map((row) => (row.id === paymentId ? { ...row, amount: Math.min(amount, most) } : row)));
  return { ...after, payments: settleVat(books, after) };
}

// ─── What counts, and when ───────────────────────────────────────────────────

export interface VatPiece {
  date: string;
  /** Below zero when it is reclaimed, or takes VAT off a sale. */
  owed: number;
  direction: "sales" | "costs";
  /** "early" is money received before its invoice. A credit note's refund names its payment. */
  source: "invoice" | "credit" | "early" | "payment";
  invoiceId: string | null;
  paymentId: string | null;
}

/** Every piece of VAT once, with the day it counts. */
export function vatPieces(books: VatBooks, basis: VatBasis): VatPiece[] {
  const pieces: VatPiece[] = [];
  const add = (
    direction: VatPiece["direction"],
    vat: number,
    piece: Omit<VatPiece, "direction" | "owed">,
  ) => {
    if (vat !== 0) pieces.push({ ...piece, direction, owed: direction === "sales" ? vat : -vat });
  };
  const byInvoice = basis === "invoices";
  if (byInvoice) {
    const known = byId(books.payments);
    for (const invoice of books.invoices) {
      const direction = invoice.direction === "sent" ? "sales" : "costs";
      const own = { invoiceId: invoice.id, paymentId: null };
      const sign = invoice.credits ? -1 : 1;
      let rest = invoice.vat;
      for (const share of invoiceShares(invoice, known)) {
        if (!invoice.credits && (invoice.direction === "received" || share.date >= invoice.vatDate)) continue;
        add(direction, sign * share.vat, {
          ...own, paymentId: share.id, date: share.date, source: invoice.credits ? "credit" : "early",
        });
        rest -= share.vat;
      }
      add(direction, sign * rest, { ...own, date: invoice.vatDate, source: invoice.credits ? "credit" : "invoice" });
    }
  }
  const parts = byInvoice ? invoicedParts(books) : new Map<string, { amount: number; vat: number }>();
  for (const payment of books.payments) {
    const vat = uninvoiced(payment, parts.get(payment.id)).vat ?? 0;
    // The same VAT is owed either way. A refund only changes which side it is on.
    add(countsAs(payment) === "income" ? "sales" : "costs", countedAmount(vat, payment), {
      date: payment.date, source: "payment", invoiceId: null, paymentId: payment.id,
    });
  }
  return pieces;
}

// ─── VAT quarters ────────────────────────────────────────────────────────────

/** Which months quarters end in: 0 for March, 1 for April, 2 for May, and every third month after. */
export type VatQuarterEnds = 0 | 1 | 2;

export interface VatQuarterDates {
  start: string;
  end: string;
  /** When the return and the payment are normally due: a month and seven days after the end. */
  due: string;
}

const isoDate = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** The quarter a day falls in. */
export function vatQuarter(date: string, ends: VatQuarterEnds): VatQuarterDates {
  const year = Number(date.slice(0, 4));
  let month = Number(date.slice(5, 7));
  while (month % 3 !== ends) month += 1;
  return { start: isoDate(year, month - 3, 1), end: isoDate(year, month, 0), due: isoDate(year, month + 1, 7) };
}

/** Quarters that begin in the month VAT starts counting, for when nobody has said. */
export const vatQuarterEndsFrom = (startDate: string) => ((Number(startDate.slice(5, 7)) + 2) % 3) as VatQuarterEnds;

export interface VatQuarter extends VatQuarterDates {
  owed: number;
  /** Credit notes come off these. */
  salesInvoiced: number;
  costsInvoiced: number;
  /** In payments with no invoice, or received before it. */
  salesPaid: number;
  costsPaid: number;
}

/**
 * Each quarter from the first to today's, and any later one that something already
 * counts in. Pieces dated before the start are left out, because the opening amount
 * holds them. The first quarter begins on the start date when that falls inside it.
 */
export function vatQuarters(
  pieces: readonly VatPiece[],
  { startDate, ends, today }: { startDate: string; ends: VatQuarterEnds; today: string },
): VatQuarter[] {
  const counted = Map.groupBy(
    pieces.filter(({ date }) => date >= startDate),
    ({ date }) => vatQuarter(date, ends).end,
  );
  const last = vatQuarter(today > startDate ? today : startDate, ends).end;
  const dates = [];
  for (let quarter = vatQuarter(startDate, ends); quarter.end <= last;) {
    dates.push(quarter);
    const [year, month] = quarter.end.split("-").map(Number);
    quarter = vatQuarter(isoDate(year, month, 1), ends);
  }
  dates.push(...[...counted.keys()].filter((end) => end > last).sort().map((end) => vatQuarter(end, ends)));
  return dates.map((quarter) => {
    const own = counted.get(quarter.end) ?? [];
    const sum = (direction: VatPiece["direction"], invoiced: boolean) => {
      const owed = total(
        own.filter((piece) =>
          piece.direction === direction && (piece.source === "invoice" || piece.source === "credit") === invoiced),
        (piece) => piece.owed,
      );
      return direction === "sales" || owed === 0 ? owed : -owed;
    };
    return {
      ...quarter,
      start: quarter.start < startDate ? startDate : quarter.start,
      owed: total(own, (piece) => piece.owed),
      salesInvoiced: sum("sales", true),
      costsInvoiced: sum("costs", true),
      salesPaid: sum("sales", false),
      costsPaid: sum("costs", false),
    };
  });
}

/** What everything that counts on or after the start date comes to. Below zero when HMRC owes you. */
export const vatCounted = (books: VatBooks, basis: VatBasis, startDate: string) =>
  total(vatPieces(books, basis).filter(({ date }) => date >= startDate), ({ owed }) => owed);

/** VAT already counted on invoices sent, for money clients have not paid yet. */
export function vatAwaitingPayment({ payments, invoices }: VatBooks, startDate: string): number {
  const known = byId(payments);
  return total(
    invoices.filter((invoice) => invoice.direction === "sent" && !invoice.credits && invoice.vatDate >= startDate),
    (invoice) => vatLeft(invoice, invoices, known),
  );
}
