import { and, eq, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { fitsDecimals, originalCurrencyDecimals } from "@sika/core/foreign-payment";
import { invoiceShares } from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { type MatchedPart, type PaymentPlace, paymentParts } from "@sika/core/payment-parts";
import { db } from "@/db/client";
import { clients, invoicePayments, invoices, projectCosts, projects, transactions } from "@/db/schema";
import type { ApiPaymentPart } from "@/types";
import type { LedgerReader } from "./ledger-lock";
import { idSchema, workspaceIdSchema } from "./validation";

/**
 * Reading where each part of a payment counts. Everything that adds up or lists payments by
 * project or client goes through here, so they all follow the rule in @sika/core/payment-parts.
 */

type Transaction = typeof transactions.$inferSelect;
type Match = typeof invoicePayments.$inferSelect;

/** The part of a payment that counts in one place, in pounds. */
export interface CountedPart {
  place: PaymentPlace;
  amount: number;
  feeAmount: number | null;
  /** Null means nobody has checked. */
  vatAmount: number | null;
  originalAmount: number | null;
  /** How much of it follows the payment's own project or client, and not an invoice's. */
  own: number;
  invoiceIds: string[];
  /** The part paid back to a client, for a credit note or because someone marked it. */
  refunded: { amount: number; vat: number } | undefined;
}

export const ownPlace = (row: Pick<Transaction, "projectId" | "projectCostId" | "clientId">): PaymentPlace =>
  ({ projectId: row.projectId, costId: row.projectCostId, clientId: row.clientId });

/** Where a match says its part counts, or null when that is wherever the payment is. */
export const matchPlace = (match: Pick<Match, "hasPlace" | "projectId" | "projectCostId" | "clientId">): PaymentPlace | null =>
  match.hasPlace ? ownPlace(match) : null;

const partOf = (where: SQL | undefined) =>
  sql`exists (select 1 from ${invoicePayments} where ${and(eq(invoicePayments.transactionId, transactions.id), where)})`;

/** A payment with money on a project, whole or in part. Pass a project or a cost to ask about one. */
export const countsOnProject = ({ projectId, costId }: { projectId?: string; costId?: string } = {}) => or(
  and(
    projectId ? eq(transactions.projectId, projectId) : isNotNull(transactions.projectId),
    costId ? eq(transactions.projectCostId, costId) : undefined,
  ),
  partOf(and(
    projectId ? eq(invoicePayments.projectId, projectId) : isNotNull(invoicePayments.projectId),
    costId ? eq(invoicePayments.projectCostId, costId) : undefined,
  )),
);

/** What invoices place somewhere of their own, out of a payment. */
const placedAmount = sql`(select coalesce(sum(${invoicePayments.amount}), 0) from ${invoicePayments}
  where ${and(eq(invoicePayments.transactionId, transactions.id), eq(invoicePayments.hasPlace, true))})`;

/** A payment with something left, besides a fee, that counts wherever it is itself. */
export const hasOwnPart = sql`${transactions.amount} - coalesce(${transactions.feeAmount}, 0) > ${placedAmount}`;

/** A payment with money that counts for one of these clients. */
export const countsForClients = (clientIds: readonly string[]) => {
  const ids = sql`(${sql.join(clientIds.map((id) => sql`${id}`), sql`, `)})`;
  return or(
    and(sql`${transactions.clientId} in ${ids}`, hasOwnPart),
    partOf(sql`${invoicePayments.clientId} in ${ids}`),
  );
};

/**
 * Loads what every payment is matched to, and returns what divides one, largest part first.
 * Pass `whole` to keep it in one part, for a payment that something else already counts in
 * full, or `ownOnly` for just what would move if the payment itself did.
 */
export async function partReader(executor: LedgerReader, workspaceId: string) {
  const rows = await executor
    .select({
      match: invoicePayments,
      date: transactions.date,
      amount: invoices.amount,
      vat: invoices.vatAmount,
      isRefund: sql<boolean>`${invoices.direction} = 'sent' and ${invoices.creditsInvoiceId} is not null`,
    })
    .from(invoicePayments)
    .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
    .innerJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
    .where(eq(invoicePayments.workspaceId, workspaceId))
    .orderBy(invoices.issueDate, invoices.createdAt, invoices.id);

  const byPayment = new Map<string, MatchedPart[]>();
  for (const own of Map.groupBy(rows, ({ match }) => match.invoiceId).values()) {
    const payments = new Map(own.map((row) => [row.match.transactionId, row]));
    const invoice = {
      amount: toMinorUnits(own[0].amount),
      vat: toMinorUnits(own[0].vat),
      payments: own.map(({ match }) => ({ id: match.transactionId, amount: toMinorUnits(match.amount) })),
    };
    for (const { id, amount, vat } of invoiceShares(invoice, payments)) {
      const { match, isRefund } = payments.get(id)!;
      const part = { invoiceId: match.invoiceId, amount, vat, place: matchPlace(match), isRefund };
      byPayment.set(id, [...(byPayment.get(id) ?? []), part]);
    }
  }

  return (row: Transaction, { whole = false, ownOnly = false } = {}): CountedPart[] => {
    const all = byPayment.get(row.id) ?? [];
    // Apart from every real place, so that what follows the payment is a part of its own.
    const place = ownOnly ? { projectId: "", costId: null, clientId: null } : ownPlace(row);
    const matches = whole ? all.map((match) => ({ ...match, place: null })) : all;
    const decimals = originalCurrencyDecimals(row.originalCurrency ?? "");
    // Four places is all that is stored.
    const originalUnit = 10 ** (fitsDecimals(row.originalAmount ?? 0, decimals) ? decimals : 4);
    return paymentParts({
      amount: toMinorUnits(row.amount),
      fee: toMinorUnits(row.feeAmount ?? 0),
      vat: row.vatAmount === null ? null : toMinorUnits(row.vatAmount),
      original: row.originalAmount === null ? null : Math.round(Number(row.originalAmount) * originalUnit),
      place,
      isRefund: row.isRefund && row.type === "expense",
    }, matches).filter((part) => !ownOnly || part.place === place).map((part) => ({
      place: part.place,
      amount: fromMinorUnits(part.amount),
      feeAmount: row.feeAmount === null ? null : fromMinorUnits(part.fee),
      vatAmount: part.vat === null ? null : fromMinorUnits(part.vat),
      originalAmount: part.original === null ? null : part.original / originalUnit,
      own: fromMinorUnits(part.own),
      invoiceIds: part.invoiceIds,
      // A transfer fee is never on a credit note, and it is not the client's to pay either.
      refunded: part.refunded.amount === 0 ? undefined
        : part.refunded.amount >= part.amount - part.fee
          ? { amount: fromMinorUnits(part.amount), vat: fromMinorUnits(part.vat ?? 0) }
          : { amount: fromMinorUnits(part.refunded.amount), vat: fromMinorUnits(part.refunded.vat) },
    }));
  };
}

/**
 * Whether all of a payment counts for one client or their own projects. If not, they must not
 * be shown its full amount, because the rest could be what another client paid.
 */
export const isAllForClient = (parts: readonly CountedPart[], clientId: string, projectIds: ReadonlySet<string>) =>
  parts.every(({ place }) => place.clientId === clientId || (place.projectId !== null && projectIds.has(place.projectId)));

export type PartReader = Awaited<ReturnType<typeof partReader>>;

/** What each part of a payment is for, largest first. */
export async function listParts(workspaceId: string, transactionId: string): Promise<ApiPaymentPart[]> {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(transactionId);
  const [row] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.id, transactionId)))
    .limit(1);
  if (!row) return [];
  const parts = (await partReader(db, workspaceId))(row);
  const known = <Id>(ids: (Id | null)[]) => ids.filter((id): id is Id => id !== null);
  const [projectRows, costRows, clientRows, invoiceRows] = await Promise.all([
    db.select({ id: projects.id, name: projects.name }).from(projects)
      .where(inArray(projects.id, known(parts.map(({ place }) => place.projectId)))),
    db.select({ id: projectCosts.id, name: projectCosts.name }).from(projectCosts)
      .where(inArray(projectCosts.id, known(parts.map(({ place }) => place.costId)))),
    db.select({ id: clients.id, name: clients.name }).from(clients)
      .where(inArray(clients.id, known(parts.map(({ place }) => place.clientId)))),
    db.select({ id: invoices.id, number: invoices.number, credits_invoice_id: invoices.creditsInvoiceId }).from(invoices)
      .where(inArray(invoices.id, parts.flatMap(({ invoiceIds }) => invoiceIds))),
  ]);
  const nameIn = (rows: { id: string; name: string }[], id: string | null) => rows.find((named) => named.id === id)?.name ?? null;
  return parts.map(({ place, amount, own, invoiceIds }) => ({
    amount,
    own_amount: own,
    project_id: place.projectId,
    project_name: nameIn(projectRows, place.projectId),
    cost_name: nameIn(costRows, place.costId),
    client_id: place.clientId,
    client_name: nameIn(clientRows, place.clientId),
    invoices: invoiceIds.flatMap((id) => {
      const invoice = invoiceRows.find((named) => named.id === id);
      return invoice ? [{ number: invoice.number, credits_invoice_id: invoice.credits_invoice_id }] : [];
    }),
  }));
}
