import { and, desc, isNull, notInArray, sql } from "drizzle-orm";
import {
  invoicedParts,
  uninvoiced,
  vatAwaitingPayment,
  vatPieces,
  vatQuarters,
} from "@sika/core/invoices";
import { fromMinorUnits } from "@sika/core/money";
import { transactions } from "@/db/schema";
import { describePiece, suggestInvoices, vatNotCounted } from "@/lib/invoices";
import type { ApiVatPiece, ApiVatPosition } from "@/types";
import { invoicePaymentResponse, loadCounted, owedOn, readTogether, vatPayments, vatSettings } from "./invoices";
import { list as listProjects } from "./projects";
import { vatPaymentResponse } from "./transactions";
import { boundedDateSchema, workspaceIdSchema } from "./validation";
import { usesVat } from "./vat";

const UNCHECKED_LIMIT = 50;
const PIECE_LIMIT = 500;

/** What to set aside for HMRC and by VAT quarter, counted the way the owner chose. Null while VAT is off. */
export async function getVatByQuarter(workspaceId: string, today: string): Promise<ApiVatPosition | null> {
  workspaceIdSchema.parse(workspaceId);
  boundedDateSchema.parse(today);
  const plans = await listProjects(workspaceId);
  return readTogether(async (tx) => {
    const settings = await vatSettings(tx, workspaceId);
    if (!settings) return null;
    const { startDate, basis } = settings;
    const { list: rows, books } = await loadCounted(tx, workspaceId, settings);
    const { opening, paidToHmrc, receivedFromHmrc, owed } = await owedOn(tx, workspaceId, settings, books);
    const quarters = vatQuarters(vatPieces(books, basis ?? "payments"), { startDate, ends: settings.ends, today });

    const parts = invoicedParts(books);
    const covered = books.payments.filter((payment) => uninvoiced(payment, parts.get(payment.id)).amount === 0)
      .map(({ id }) => id);
    const unchecked = and(
      vatPayments(workspaceId),
      sql`${transactions.date} >= ${startDate}`,
      isNull(transactions.vatAmount),
      notInArray(transactions.id, covered),
    );
    const uncheckedRows = await tx
      .select()
      .from(transactions)
      .where(unchecked)
      .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
      .limit(UNCHECKED_LIMIT);
    const suggested = suggestInvoices(rows, uncheckedRows.map((row) => invoicePaymentResponse(row)));
    const notCounted = vatNotCounted(plans, rows);

    return {
      start_date: startDate,
      basis,
      opening: fromMinorUnits(opening),
      paid_to_hmrc: fromMinorUnits(paidToHmrc),
      received_from_hmrc: fromMinorUnits(receivedFromHmrc),
      owed: fromMinorUnits(owed),
      awaiting_payment: fromMinorUnits(vatAwaitingPayment(books, startDate)),
      quarters: quarters.map((quarter) => ({
        start: quarter.start,
        end: quarter.end,
        due: quarter.due,
        owed: fromMinorUnits(quarter.owed),
        sales_invoiced: fromMinorUnits(quarter.salesInvoiced),
        sales_paid: fromMinorUnits(quarter.salesPaid),
        costs_invoiced: fromMinorUnits(quarter.costsInvoiced),
        costs_paid: fromMinorUnits(quarter.costsPaid),
      })),
      unchecked_count: await tx.$count(transactions, unchecked),
      unchecked: uncheckedRows.map((row) => {
        const part = parts.get(row.id);
        const invoice = suggested.get(row.id);
        return {
          ...vatPaymentResponse(row),
          invoiced_amount: fromMinorUnits(part?.amount ?? 0),
          invoiced_vat: fromMinorUnits(part?.vat ?? 0),
          invoice: invoice ? { id: invoice.id, number: invoice.number, credits_invoice_id: invoice.credits_invoice_id } : null,
        };
      }),
      projects: plans.length > 0
        ? { to_receive: fromMinorUnits(notCounted.sales), to_reclaim: fromMinorUnits(notCounted.costs) }
        : null,
      can_turn_off: !await usesVat(tx, workspaceId),
    };
  });
}

/** Everything that counts between two days, newest first. */
export async function listCounted(workspaceId: string, input: { from: string | null; to: string | null }) {
  workspaceIdSchema.parse(workspaceId);
  const from = boundedDateSchema.parse(input.from);
  const to = boundedDateSchema.parse(input.to);
  return readTogether(async (tx): Promise<{ pieces: ApiVatPiece[]; count: number }> => {
    const settings = await vatSettings(tx, workspaceId);
    if (!settings) return { pieces: [], count: 0 };
    const { list: rows, payments, books } = await loadCounted(tx, workspaceId, settings);
    const pieces = vatPieces(books, settings.basis ?? "payments")
      .filter(({ date }) => date >= settings.startDate && date >= from && date <= to)
      .sort((one, other) => other.date.localeCompare(one.date));
    const invoicesById = new Map(rows.map((row) => [row.id, row]));
    const paymentsById = new Map([...rows.flatMap((row) => row.payments), ...payments].map((row) => [row.id, row]));
    return {
      count: pieces.length,
      pieces: pieces.slice(0, PIECE_LIMIT).map((piece) => describePiece(piece, invoicesById, paymentsById)),
    };
  });
}
