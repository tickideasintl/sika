import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { toMinorUnits } from "@sika/core/money";
import { countsAs } from "@sika/core/refunds";
import { db } from "@/db/client";
import {
  accountTransfers,
  clients,
  debtPayments,
  debtsCredits,
  financialAccounts,
  givingRecipients,
  incomeAllocations,
  invoicePayments,
  projects,
  recurringMoneyOccurrences,
  recurringMoneySettlements,
  transactionDocuments,
  transactions,
} from "@/db/schema";
import { formatCalendarDate } from "@/lib/civil-date";
import { invoiceList, takeOffFirst } from "@/lib/invoices";
import { formatCurrency } from "@/lib/utils";
import {
  feeFingerprint,
  MATCH_WINDOW_DAYS,
  openQuestions,
  type ImportAnswers,
  type MatchKind,
  type MatchOption,
  type MatchQuestion,
} from "@/lib/import-matching";
import { assertInWorkspace } from "./financial-accounts";
import { invoicesHolding, holdInvoices } from "./invoices";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { releaseReserves, syncIncomeAllocation } from "./stewardship-allocations";
import { idSchema, transferChangeSchema, workspaceIdSchema } from "./validation";
import { ownerUserId } from "./workspaces";

type Account = typeof financialAccounts.$inferSelect;
type Transaction = typeof transactions.$inferSelect;
type Transfer = typeof accountTransfers.$inferSelect;

/** Carries a sentence written for the user. */
export class TransferMatchError extends Error {}

/** One movement of money in an account, from a file or already recorded. */
interface Movement {
  lineNumber: number;
  type: Transaction["type"];
  amount: number;
  date: string;
  payee: string | null;
  notes: string | null;
  /** The part of `amount` kept as a fee, which never reaches the other account. */
  fee?: number;
}

export interface ImportMovement extends Movement {
  fingerprint: string;
  /** What the fingerprint is without the bank reference, as an import that did not match that column saved it. */
  unreferenced?: string;
  /** What this row's fingerprint and date were if it was imported with day and month swapped. */
  swapped?: { fingerprint: string; date: string };
}

function canMoveDate({ status, date }: Transaction, nextDate: string, account?: Account) {
  return status !== "reconciled"
    && !(account?.reconciledAt && (date <= account.reconciledAt || nextDate <= account.reconciledAt));
}

interface FoundOption {
  option: MatchOption;
  transaction?: Transaction;
  transfer?: Transfer;
}

interface Found {
  accounts: Map<string, Account>;
  /** Every option by row, then by option id. */
  byLine: Map<number, Map<string, FoundOption>>;
}

const isIncoming = (type: Transaction["type"]) => type === "income";

/** What moves between the accounts: a fee is spending in the account it was taken from. */
function transferAmount({ type, amount, fee = 0 }: Movement) {
  return Math.round((isIncoming(type) ? amount + fee : amount - fee) * 100) / 100;
}

function daysApart(left: string, right: string) {
  return Math.abs(Date.parse(left) - Date.parse(right)) / 86_400_000;
}

function shiftDays(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

function describe(row: Pick<Transaction, "payee" | "notes">) {
  return [row.payee, row.notes].map((text) => text?.trim()).filter(Boolean).join(" · ") || null;
}

interface TransferSide {
  account: Account;
  /** The day the money moved in this account, when that is known. */
  date: string | null;
  /** Whether a transaction being replaced already counts it in the balance. */
  recorded: boolean;
}

/**
 * The date for a transfer that replaces up to two transactions: the day the money
 * left, or the day it arrived if only that fits. Money already in a reconciled
 * balance may only be replaced by the same money on the same date, so the balance
 * that was agreed with the statement cannot move. Money counts from the day an
 * account opens, so a date on the other side of that day would change its balance.
 */
function transferDate(from: TransferSide, to: TransferSide) {
  const isOpen = ({ reconciledAt }: Account, date: string) => !reconciledAt || date > reconciledAt;
  const problem = (side: TransferSide, date: string) => {
    const { account } = side;
    const recorded = side.recorded ? side.date : null;
    if (side.date && (side.date >= account.openingDate) !== (date >= account.openingDate)) {
      return `${account.name} opened on ${formatCalendarDate(account.openingDate)}, so a transfer on ${formatCalendarDate(date)} would change its balance`;
    }
    return recorded === date || (isOpen(account, date) && (!recorded || isOpen(account, recorded)))
      ? null
      : `${account.name} is reconciled through ${formatCalendarDate(account.reconciledAt!)}, so its balance on ${formatCalendarDate(recorded && !isOpen(account, recorded) ? recorded : date)} cannot change`;
  };
  const dates = [from.date, to.date].filter((date) => date !== null);
  const date = dates.find((item) => !problem(from, item) && !problem(to, item));
  if (date) return date;
  throw new TransferMatchError(`${problem(from, dates[0]) ?? problem(to, dates[0])}.`);
}

/** Why a payment typed in without an account cannot join the one its file row is from, if it cannot. */
function joinReason(account: Account, paymentDate: string, rowDate: string) {
  const fix = `Change its date to ${formatCalendarDate(rowDate)} in Transactions, then check the file again.`;
  if (account.reconciledAt && paymentDate <= account.reconciledAt) {
    return `${account.name} is reconciled through ${formatCalendarDate(account.reconciledAt)}, so a payment on ${formatCalendarDate(paymentDate)} cannot be added to it. ${fix}`;
  }
  if ((paymentDate >= account.openingDate) !== (rowDate >= account.openingDate)) {
    return `${account.name} opened on ${formatCalendarDate(account.openingDate)}, between the two dates, so its balance would be wrong. ${fix}`;
  }
  return null;
}

/**
 * Why each transaction must stay a transaction, by id. Turning one into a
 * transfer removes it, so anything that relies on it has to be let go first.
 */
async function reasonsToKeep(executor: LedgerReader, workspaceId: string, rows: Transaction[]) {
  const reasons = new Map<string, string>();
  if (rows.length === 0) return reasons;
  const ids = rows.map(({ id }) => id);
  const [settlements, documents, gifts, clientRows, recipientRows, projectRows] = [
    await executor
      .select({
        id: recurringMoneySettlements.transactionId,
        name: recurringMoneyOccurrences.name,
        month: recurringMoneyOccurrences.periodMonth,
      })
      .from(recurringMoneySettlements)
      .innerJoin(recurringMoneyOccurrences, eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id))
      .where(and(
        eq(recurringMoneySettlements.workspaceId, workspaceId),
        inArray(recurringMoneySettlements.transactionId, ids),
      )),
    await executor.select({ id: transactionDocuments.transactionId }).from(transactionDocuments)
      .where(and(eq(transactionDocuments.workspaceId, workspaceId), inArray(transactionDocuments.transactionId, ids))),
    await executor
      .select({ id: incomeAllocations.linkedGivingTransactionId })
      .from(incomeAllocations)
      .where(and(eq(incomeAllocations.workspaceId, workspaceId), inArray(incomeAllocations.linkedGivingTransactionId, ids)))
      .groupBy(incomeAllocations.linkedGivingTransactionId)
      .having(sql`sum(${incomeAllocations.amountMinor}) < 0`),
    await executor.select({ id: transactions.id, name: clients.name }).from(transactions)
      .leftJoin(invoicePayments, eq(invoicePayments.transactionId, transactions.id))
      .innerJoin(clients, or(eq(transactions.clientId, clients.id), eq(invoicePayments.clientId, clients.id)))
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, ids))),
    await executor.select({ id: transactions.id, name: givingRecipients.name }).from(transactions)
      .innerJoin(givingRecipients, eq(transactions.givingRecipientId, givingRecipients.id))
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, ids))),
    await executor.select({ id: transactions.id, name: projects.name }).from(transactions)
      .leftJoin(invoicePayments, eq(invoicePayments.transactionId, transactions.id))
      .innerJoin(projects, or(eq(transactions.projectId, projects.id), eq(invoicePayments.projectId, projects.id)))
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, ids))),
  ];
  const invoiced = await invoicesHolding(executor, workspaceId, ids);
  const settled = new Map(settlements.map((row) => [row.id, row]));
  const clientNames = new Map(clientRows.map(({ id, name }) => [id, name]));
  const recipientNames = new Map(recipientRows.map(({ id, name }) => [id, name]));
  const projectNames = new Map(projectRows.map(({ id, name }) => [id, name]));
  const documented = new Set(documents.map(({ id }) => id));
  const fulfilled = new Set(gifts.map(({ id }) => id));
  for (const row of rows) {
    const payment = settled.get(row.id);
    const onInvoices = invoiced.get(row.id);
    const reason = onInvoices
      ? `It is on ${invoiceList(onInvoices)}. ${takeOffFirst(onInvoices)}.`
      : projectNames.has(row.id)
      ? `It is on the project ${projectNames.get(row.id)}. Take it off the project first.`
      : payment
      ? `It is recorded as the ${formatCalendarDate(payment.month, { month: "long", year: "numeric" })} payment for ${payment.name}. Undo that payment first.`
      : clientNames.has(row.id)
        ? `It is recorded against ${clientNames.get(row.id)}. Remove them from the transaction first.`
        : recipientNames.has(row.id)
          ? `It is recorded as a gift to ${recipientNames.get(row.id)}. Remove the recipient first if it was not a gift.`
          : fulfilled.has(row.id)
            ? "It is recorded as a gift from your giving reserve."
            : documented.has(row.id) || row.receiptStorageId
              ? "It has a receipt or document attached, which a transfer cannot keep. Remove that first."
              : row.vatSettlement
                ? "It is marked as a payment to or from HMRC. Change its VAT first if it was not."
                : Number(row.vatAmount) > 0
                ? `It has £${Number(row.vatAmount).toFixed(2)} of VAT recorded, and a transfer has none. Change its VAT first if it was not a sale or a purchase.`
                : row.originalCurrency
                ? `It is a payment in ${row.originalCurrency}. A transfer moves the same amount between two of your accounts.`
                : row.status === "pending"
                  ? "It is still pending. Mark it as cleared first."
                  : null;
    if (reason) reasons.set(row.id, reason);
  }
  return reasons;
}

/**
 * Whether spending would vanish if a payment into a debt's account stopped being
 * an expense. Something else has to record it: purchases on that account, or a
 * payment logged on the debt that reports count. Pass the money going out.
 */
async function debtReason(
  executor: LedgerReader,
  workspaceId: string,
  payment: { amount: string | number; date: string },
  account: Account,
) {
  const [debt] = await executor
    .select({ id: debtsCredits.id, name: debtsCredits.name, paid: debtsCredits.paymentsInTransactions })
    .from(debtsCredits)
    .where(and(eq(debtsCredits.workspaceId, workspaceId), eq(debtsCredits.financialAccountId, account.id)))
    .limit(1);
  if (!debt) return null;
  const [purchase] = await executor.select({ id: transactions.id }).from(transactions)
    .where(and(eq(transactions.accountId, account.id), ne(transactions.type, "income"))).limit(1);
  if (purchase) return null;
  if (!debt.paid) {
    const [logged] = await executor.select({ id: debtPayments.id }).from(debtPayments)
      .where(and(
        eq(debtPayments.debtId, debt.id),
        eq(debtPayments.amount, Number(payment.amount).toFixed(2)),
        gte(debtPayments.paidAt, shiftDays(payment.date, -MATCH_WINDOW_DAYS)),
        lte(debtPayments.paidAt, shiftDays(payment.date, MATCH_WINDOW_DAYS)),
      )).limit(1);
    if (logged) return null;
  }
  return `It is the only record of this spending on ${debt.name}. As a transfer it would leave your reports. ${
    debt.paid
      ? `Record the purchases on ${account.name} first.`
      : `Log the payment on the debt, or record the purchases on ${account.name}, first.`
  }`;
}

async function findOptions(
  executor: LedgerReader,
  workspaceId: string,
  accountId: string | null,
  movements: ImportMovement[] | Movement[],
  { payments, onlyOtherAccountId, ignoreId, recorded = false, includeImportedTransfers = false, recordsPurchases = false }: {
    /** Whether to look for the same payment typed into this account, or without one. */
    payments: boolean;
    onlyOtherAccountId?: string;
    ignoreId?: string;
    /** Whether the account's balance already counts these movements. */
    recorded?: boolean;
    /** Whether a transfer already linked to a file row could still be this movement. */
    includeImportedTransfers?: boolean;
    /** Whether these movements include spending on this account. */
    recordsPurchases?: boolean;
  },
): Promise<Found> {
  const accountRows = await executor.select().from(financialAccounts)
    .where(eq(financialAccounts.workspaceId, workspaceId));
  const accounts = new Map(accountRows.map((account) => [account.id, account]));
  const byLine: Found["byLine"] = new Map();
  if (movements.length === 0) return { accounts, byLine };
  const account = accountId ? accounts.get(accountId) : undefined;

  const amounts = [...new Set(movements.flatMap((row) => [row.amount, transferAmount(row)]).map((amount) => amount.toFixed(2)))];
  const dates = movements.map(({ date }) => date).sort();
  const first = shiftDays(dates[0], -MATCH_WINDOW_DAYS);
  const last = shiftDays(dates.at(-1)!, MATCH_WINDOW_DAYS);
  const swapped = movements.flatMap((row) => ("swapped" in row && row.swapped ? [row.swapped.fingerprint] : []));

  const nearby = await executor.select().from(transactions).where(and(
    eq(transactions.workspaceId, workspaceId),
    inArray(transactions.amount, amounts),
    gte(transactions.date, first),
    lte(transactions.date, last),
    account ? undefined : isNull(transactions.accountId),
  ));
  const misdated = swapped.length === 0 ? [] : await executor.select().from(transactions).where(and(
    eq(transactions.workspaceId, workspaceId),
    inArray(transactions.importFingerprint, swapped),
  ));
  const recordedTransfers = account ? await executor.select().from(accountTransfers).where(and(
    eq(accountTransfers.workspaceId, workspaceId),
    inArray(accountTransfers.amount, amounts),
    gte(accountTransfers.date, first),
    lte(accountTransfers.date, last),
    or(eq(accountTransfers.fromAccountId, account.id), eq(accountTransfers.toAccountId, account.id)),
  )) : [];

  const misdatedTransfers = swapped.length === 0 ? [] : await executor.select().from(accountTransfers).where(and(
    eq(accountTransfers.workspaceId, workspaceId),
    or(
      inArray(accountTransfers.fromImportFingerprint, swapped),
      inArray(accountTransfers.toImportFingerprint, swapped),
    ),
  ));
  const otherAccount = ({ fromAccountId, toAccountId }: Transfer) =>
    accounts.get(fromAccountId === accountId ? toAccountId : fromAccountId);

  const nearbyByAmount = Map.groupBy(nearby, (row) => toMinorUnits(row.amount));
  const transfersByAmount = Map.groupBy(recordedTransfers, (row) => toMinorUnits(row.amount));
  const misdatedByFingerprint = new Map(misdated.map((row) => [row.importFingerprint, row]));
  const reasons = await reasonsToKeep(executor, workspaceId, nearby.filter((row) => row.accountId !== accountId));

  for (const row of movements) {
    const options = new Map<string, FoundOption>();
    const add = (
      kind: MatchKind,
      record: { id: string; date: string; amount: string } & Partial<Pick<Transaction, "type" | "payee" | "category" | "notes" | "accountId">>,
      found: Pick<FoundOption, "transaction" | "transfer">,
      other: Account | undefined,
      blocked: string | null = null,
      note: string | null = null,
    ) => {
      const id = `${kind}:${record.id}`;
      options.set(id, {
        ...found,
        option: {
          id,
          kind,
          date: record.date,
          amount: Number(record.amount),
          distance: daysApart(record.date, row.date),
          type: record.type ?? null,
          payee: record.payee ?? null,
          category: record.category ?? null,
          notes: record.notes ?? null,
          accountName: account?.name ?? null,
          otherAccountId: other?.id ?? null,
          otherAccountName: other?.name ?? null,
          blocked,
          note,
        },
      });
    };

    if ("swapped" in row && row.swapped) {
      const { fingerprint } = row.swapped;
      const earlier = misdatedByFingerprint.get(fingerprint);
      if (earlier) {
        add("misdated", earlier, { transaction: earlier }, undefined, null, canMoveDate(earlier, row.date, account)
          ? null
          : "It is in a reconciled period, so its date will stay as it is.");
      }
      const transfer = misdatedTransfers.find((item) =>
        [item.fromImportFingerprint, item.toImportFingerprint].includes(fingerprint));
      if (transfer) add("transfer", transfer, { transfer }, otherAccount(transfer), null);
    }
    const incoming = isIncoming(row.type);
    const moved = transferAmount(row);
    const unreferenced = "unreferenced" in row ? row.unreferenced : undefined;
    const feeNote = row.fee ? `Its fee of ${formatCurrency(row.fee, account?.currency)} is added as spending.` : null;
    const near = (date: string) => daysApart(date, row.date) <= MATCH_WINDOW_DAYS;

    for (const transfer of moved > 0 ? transfersByAmount.get(toMinorUnits(moved)) ?? [] : []) {
      const mine = incoming ? transfer.toAccountId : transfer.fromAccountId;
      const taken = incoming ? transfer.toImportFingerprint : transfer.fromImportFingerprint;
      if (mine !== accountId || (taken && taken !== unreferenced && !includeImportedTransfers) || !near(transfer.date)) continue;
      const other = otherAccount(transfer);
      if (onlyOtherAccountId && other?.id !== onlyOtherAccountId) continue;
      const counted = !account || (transfer.date >= account.openingDate) === (row.date >= account.openingDate);
      add("transfer", transfer, { transfer }, other, counted ? null : `${account.name} opened on ${
        formatCalendarDate(account.openingDate)}, between the two dates, so its balance would be wrong. Delete that transfer under Accounts, then check the file again.`,
      taken ? null : feeNote);
    }

    for (const candidate of payments ? nearbyByAmount.get(toMinorUnits(row.amount)) ?? [] : []) {
      // Giving is compared by direction: a bank file cannot tell a gift from any other payment.
      if (isIncoming(candidate.type) !== incoming || !near(candidate.date)) continue;
      if (candidate.accountId === accountId) {
        if (!candidate.importFingerprint || candidate.importFingerprint === unreferenced) {
          add("payment", candidate, { transaction: candidate }, undefined);
        }
      } else if (account && !candidate.accountId && !candidate.importFingerprint) {
        add("unassigned", candidate, { transaction: candidate }, undefined, joinReason(account, candidate.date, row.date));
      }
    }

    for (const candidate of moved > 0 ? nearbyByAmount.get(toMinorUnits(moved)) ?? [] : []) {
      if (candidate.id === ignoreId || candidate.accountId === accountId || !near(candidate.date)) continue;
      const other = candidate.accountId ? accounts.get(candidate.accountId) : undefined;
      if (!account || !other || isIncoming(candidate.type) === incoming) continue;
      if (onlyOtherAccountId && other.id !== onlyOtherAccountId) continue;
      if (other.currency !== account.currency) continue;
      let blocked = reasons.get(candidate.id) ?? null;
      if (!blocked && !(incoming && recordsPurchases)) {
        blocked = await debtReason(executor, workspaceId, incoming ? candidate : { amount: moved, date: row.date }, incoming ? account : other);
      }
      if (!blocked) {
        try {
          const mine = { account, date: row.date, recorded };
          const theirs = { account: other, date: candidate.date, recorded: true };
          transferDate(incoming ? theirs : mine, incoming ? mine : theirs);
        } catch (error) {
          if (!(error instanceof TransferMatchError)) throw error;
          blocked = error.message;
        }
      }
      add("side", candidate, { transaction: candidate }, other, blocked, feeNote);
    }
    if (options.size > 0) byLine.set(row.lineNumber, options);
  }
  return { accounts, byLine };
}

function toQuestions({ byLine }: Found): MatchQuestion[] {
  return [...byLine].map(([lineNumber, options]) => ({
    lineNumber,
    options: [...options.values()].map(({ option }) => option),
  }));
}

/** Rows that stay as spending count as purchases on the account, and so does a payment that joins it. */
function importOptions(rows: ImportMovement[], answers: ImportAnswers = {}) {
  return {
    payments: true,
    recordsPurchases: rows.some(({ type, lineNumber }) => {
      const { match, transferAccountId } = answers[lineNumber] ?? {};
      return !isIncoming(type) && (match ? match.startsWith("unassigned:") : !transferAccountId);
    }),
  };
}

/**
 * Leave out rows an earlier import already recorded, as a transaction or as one
 * side of a transfer. A row recorded with day and month swapped is kept, so the
 * user can be asked about it, and listed in `recorded`: it is never added again.
 */
export async function skipImportedRows<Row extends ImportMovement>(
  executor: LedgerReader,
  workspaceId: string,
  rows: Row[],
) {
  const fingerprints = [...new Set(rows.flatMap((row) =>
    [row.fingerprint, ...(row.swapped ? [row.swapped.fingerprint] : [])]))];
  const recorded = new Set<string>();
  const duplicateLineNumbers: number[] = [];
  if (fingerprints.length === 0) return { rows, recorded, duplicateLineNumbers };
  const imported = await executor.select({ fingerprint: transactions.importFingerprint, date: transactions.date })
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.importFingerprint, fingerprints)));
  const transferred = await executor
    .select({ from: accountTransfers.fromImportFingerprint, to: accountTransfers.toImportFingerprint })
    .from(accountTransfers)
    .where(and(eq(accountTransfers.workspaceId, workspaceId), or(
      inArray(accountTransfers.fromImportFingerprint, fingerprints),
      inArray(accountTransfers.toImportFingerprint, fingerprints),
    )));
  const dates = new Map(imported.map(({ fingerprint, date }) => [fingerprint, date]));
  const inTransfers = new Set(transferred.flatMap(({ from, to }) => [from, to]));
  const kept = rows.filter((row) => {
    const { fingerprint, swapped } = row;
    const isSwapped = swapped?.fingerprint === fingerprint && dates.get(fingerprint) === swapped.date;
    const isDuplicate = inTransfers.has(fingerprint) || (dates.has(fingerprint) && !isSwapped)
      || Boolean(swapped && dates.get(swapped.fingerprint) === row.date);
    if (isDuplicate) duplicateLineNumbers.push(row.lineNumber);
    else if (dates.has(fingerprint)) recorded.add(fingerprint);
    return !isDuplicate;
  });
  return { rows: kept, recorded, duplicateLineNumbers };
}

/** What the rows of a file might already be in Sika. */
export async function findImportQuestions(
  executor: LedgerReader,
  workspaceId: string,
  accountId: string | null,
  rows: ImportMovement[],
) {
  return toQuestions(await findOptions(executor, workspaceId, accountId, rows, importOptions(rows)));
}

function assertSameCurrency(from: Account, to: Account) {
  if (from.currency !== to.currency) {
    throw new TransferMatchError(
      `These accounts are labelled ${from.currency} and ${to.currency}. The workspace owner can correct the currency label in Settings, then record the transfer.`,
    );
  }
}

async function insertTransfer(
  tx: LedgerTransaction,
  workspaceId: string,
  userId: string,
  row: Movement & { fingerprint: string | null },
  mine: TransferSide,
  theirs: TransferSide & { fingerprint: string | null },
) {
  const incoming = isIncoming(row.type);
  const [from, to] = incoming ? [theirs, mine] : [mine, theirs];
  assertSameCurrency(from.account, to.account);
  const [transfer] = await tx.insert(accountTransfers).values({
    id: crypto.randomUUID(),
    userId,
    workspaceId,
    fromAccountId: from.account.id,
    toAccountId: to.account.id,
    amount: transferAmount(row).toFixed(2),
    date: transferDate(from, to),
    notes: describe(row),
    fromImportFingerprint: incoming ? theirs.fingerprint : row.fingerprint,
    toImportFingerprint: incoming ? row.fingerprint : theirs.fingerprint,
  }).returning();
  return transfer;
}

/** Record what a file row's fee cost, once its transfer moves the rest. Skipped with the row next time. */
async function insertFee(tx: LedgerTransaction, workspaceId: string, userId: string, account: Account, row: ImportMovement) {
  if (!row.fee) return;
  await tx.insert(transactions).values({
    id: crypto.randomUUID(),
    userId,
    workspaceId,
    accountId: account.id,
    amount: row.fee.toFixed(2),
    date: row.date,
    type: "expense",
    category: "Uncategorized",
    status: "cleared",
    needsReview: true,
    payee: row.payee,
    notes: ["Transfer fee", row.notes?.trim()].filter(Boolean).join(" · "),
    importFingerprint: feeFingerprint(row.fingerprint),
  });
}

/**
 * The transaction becomes part of a transfer, so it no longer counts as income,
 * spending or giving. Documents are added without the ledger lock, so the reasons
 * to keep it are checked again once the row itself is locked.
 */
async function removeTransaction(tx: LedgerTransaction, { id, workspaceId }: Transaction) {
  const [row] = await tx.select().from(transactions).where(eq(transactions.id, id)).for("update");
  if (!row) throw new TransferMatchError("The transaction no longer exists.");
  const reason = (await reasonsToKeep(tx, workspaceId, [row])).get(id);
  if (reason) throw new TransferMatchError(reason);
  await releaseReserves(tx, row);
  await tx.delete(transactions).where(eq(transactions.id, row.id));
}

async function claimTransferSide(tx: LedgerTransaction, transfer: Transfer, incoming: boolean, fingerprint: string) {
  await tx.update(accountTransfers).set({
    ...(incoming ? { toImportFingerprint: fingerprint } : { fromImportFingerprint: fingerprint }),
    updatedAt: new Date(),
  }).where(eq(accountTransfers.id, transfer.id));
}

export interface AnsweredImport<Row> {
  /** Rows still to be added as transactions. */
  remaining: Row[];
  /** Rows recorded as a transfer, or as the other side of one. */
  transferLineNumbers: number[];
  /** Rows that were already in Sika and are now linked to the file. */
  linkedLineNumbers: number[];
}

/**
 * Carry out what the user said each row is. Refuses the whole import when a row
 * may already be recorded and nobody has said whether it is, so that nothing is
 * counted twice or merged without being told to. Call under the ledger lock.
 */
export async function applyImportAnswers<Row extends ImportMovement>(
  tx: LedgerTransaction,
  workspaceId: string,
  userId: string,
  accountId: string | null,
  rows: Row[],
  /** Fingerprints among the rows that are already recorded, so they can only be matched. */
  recorded: Set<string>,
  answers: ImportAnswers,
): Promise<AnsweredImport<Row>> {
  const found = await findOptions(tx, workspaceId, accountId, rows, importOptions(rows, answers));
  const relevant: ImportAnswers = Object.fromEntries(
    rows.flatMap(({ lineNumber }) => (answers[lineNumber] ? [[lineNumber, answers[lineNumber]]] : [])),
  );
  const unanswered = openQuestions(toQuestions(found), relevant).size;
  if (unanswered > 0) {
    throw new TransferMatchError(
      `${unanswered} row${unanswered === 1 ? "" : "s"} may already be in Sika. Check the file again and answer for ${unanswered === 1 ? "it" : "each"} before importing.`,
    );
  }
  const used = new Set<string>();
  const result: AnsweredImport<Row> = { remaining: [], transferLineNumbers: [], linkedLineNumbers: [] };
  for (const row of rows) {
    const answer = relevant[row.lineNumber];
    if (!answer?.match && (!answer?.transferAccountId || recorded.has(row.fingerprint))) {
      result.remaining.push(row);
      continue;
    }
    try {
      if (answer.match) {
        const match = found.byLine.get(row.lineNumber)?.get(answer.match);
        if (!match || used.has(answer.match)) {
          throw new TransferMatchError("What it was matched to has changed since you checked the file. Check it again.");
        }
        if (match.option.blocked) throw new TransferMatchError(match.option.blocked);
        used.add(answer.match);
        await applyMatch(tx, workspaceId, userId, found.accounts, accountId, row, match);
        const isTransfer = match.option.kind === "transfer" || match.option.kind === "side";
        (isTransfer ? result.transferLineNumbers : result.linkedLineNumbers).push(row.lineNumber);
      } else {
        const account = accountId ? found.accounts.get(accountId) : undefined;
        const other = found.accounts.get(answer.transferAccountId!);
        if (!account) throw new TransferMatchError("Choose which account this file is from to record transfers.");
        if (!other || other.id === account.id) throw new TransferMatchError("Choose another of your accounts.");
        if (transferAmount(row) <= 0) throw new TransferMatchError("It is only a fee, so nothing was transferred.");
        const debt = isIncoming(row.type) ? null : await debtReason(
          tx, workspaceId, { amount: transferAmount(row), date: row.date }, other,
        );
        if (debt) throw new TransferMatchError(debt);
        await insertFee(tx, workspaceId, userId, account, row);
        await insertTransfer(tx, workspaceId, userId, row,
          { account, date: row.date, recorded: false },
          { account: other, date: null, recorded: false, fingerprint: null });
        result.transferLineNumbers.push(row.lineNumber);
      }
    } catch (error) {
      if (!(error instanceof TransferMatchError)) throw error;
      throw new TransferMatchError(`Row ${row.lineNumber}: ${error.message}`);
    }
  }
  return result;
}

async function applyMatch(
  tx: LedgerTransaction,
  workspaceId: string,
  userId: string,
  accounts: Map<string, Account>,
  accountId: string | null,
  row: ImportMovement,
  { option, transaction, transfer }: FoundOption,
) {
  const account = accountId ? accounts.get(accountId) : undefined;
  if (transfer) {
    const taken = isIncoming(row.type) ? transfer.toImportFingerprint : transfer.fromImportFingerprint;
    if (taken) {
      await tx.update(transactions).set({ importFingerprint: feeFingerprint(row.fingerprint) })
        .where(and(eq(transactions.workspaceId, workspaceId), eq(transactions.importFingerprint, feeFingerprint(taken))));
    } else {
      await insertFee(tx, workspaceId, userId, account!, row);
    }
    await claimTransferSide(tx, transfer, isIncoming(row.type), row.fingerprint);
    return;
  }
  if (!transaction) throw new TransferMatchError("The transaction no longer exists.");
  if (option.kind === "side") {
    await removeTransaction(tx, transaction);
    await insertFee(tx, workspaceId, userId, account!, row);
    await insertTransfer(tx, workspaceId, userId, row, { account: account!, date: row.date, recorded: false }, {
      account: accounts.get(transaction.accountId!)!,
      date: transaction.date,
      recorded: true,
      fingerprint: transaction.importFingerprint,
    });
    return;
  }
  const date = option.kind === "misdated" && canMoveDate(transaction, row.date, account)
    ? row.date
    : transaction.date;
  // The bank has now confirmed a payment that was waiting to clear.
  const clears = transaction.status === "pending" && (!account?.reconciledAt || date > account.reconciledAt);
  if (transaction.type === "giving" && date !== transaction.date) await releaseReserves(tx, transaction);
  const settleInvoices = await holdInvoices(tx, workspaceId, transaction.id);
  const [updated] = await tx.update(transactions).set({
    importFingerprint: row.fingerprint,
    date,
    ...(option.kind === "unassigned" && { accountId }),
    ...(clears && { status: "cleared" as const }),
    updatedAt: new Date(),
  }).where(eq(transactions.id, transaction.id)).returning();
  if (countsAs(updated) === "income" && (clears || date !== transaction.date)) {
    await syncIncomeAllocation(tx, updated, "adjustment", "Income matched to a bank file");
  }
  await settleInvoices();
}

export interface TransferChange {
  otherAccountId: string;
  /** The account of a transaction that has none. */
  accountId?: string | null;
  match?: string;
  declined?: string[];
}

async function loadForChange(executor: LedgerReader, workspaceId: string, id: string, chosenAccountId?: string | null) {
  const [row] = await executor.select().from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.workspaceId, workspaceId))).limit(1);
  if (!row) throw new Error("Transaction not found or unauthorized");
  const accountId = row.accountId ?? chosenAccountId ?? null;
  if (accountId) await assertInWorkspace(workspaceId, accountId, executor);
  const movement = {
    lineNumber: 0, type: row.type, amount: Number(row.amount), date: row.date, payee: row.payee, notes: row.notes,
  };
  const blocked = (await reasonsToKeep(executor, workspaceId, [row])).get(row.id) ?? null;
  return { row, accountId, movement, blocked };
}

/** Whether a transaction can become a transfer, and what its other side might be. */
export async function getTransferOptions(workspaceId: string, id: string, chosenAccountId?: string | null) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const { row, accountId, movement, blocked } = await loadForChange(db, workspaceId, id, chosenAccountId);
  if (blocked || !accountId) return { blocked, options: [] };
  const found = await findOptions(db, workspaceId, accountId, [movement], {
    payments: false, ignoreId: id, recorded: row.accountId !== null, includeImportedTransfers: !row.importFingerprint,
  });
  return { blocked, options: toQuestions(found)[0]?.options ?? [] };
}

/**
 * Replace a transaction with a transfer. Its file row, if it came from one, moves
 * with it, so importing that file again still skips it.
 */
export async function changeToTransfer(workspaceId: string, id: string, input: TransferChange) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const { otherAccountId, match: matchId, declined, accountId: chosen } = transferChangeSchema.parse(input);
  const userId = await ownerUserId(workspaceId);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const { row, accountId, movement, blocked } = await loadForChange(tx, workspaceId, id, chosen);
    if (blocked) throw new TransferMatchError(blocked);
    if (!accountId) throw new TransferMatchError("Choose the account this transaction belongs to.");
    if (otherAccountId === accountId) throw new TransferMatchError("Choose two different accounts.");
    const account = await assertInWorkspace(workspaceId, accountId, tx);
    const other = await assertInWorkspace(workspaceId, otherAccountId, tx);
    const found = await findOptions(tx, workspaceId, accountId, [movement], {
      payments: false, onlyOtherAccountId: otherAccountId, ignoreId: id, recorded: row.accountId !== null,
      includeImportedTransfers: !row.importFingerprint,
    });
    if (openQuestions(toQuestions(found), { 0: { match: matchId, declined } }).size > 0) {
      throw new TransferMatchError(
        `${other.name} already has the same amount within a few days. Say whether it is the other side of this transfer.`,
      );
    }
    const match = matchId ? found.byLine.get(0)?.get(matchId) : undefined;
    if (matchId && !match) throw new TransferMatchError("The other side has changed. Close this and try again.");
    if (match?.option.blocked) throw new TransferMatchError(match.option.blocked);
    const debt = isIncoming(row.type) ? null : await debtReason(tx, workspaceId, row, other);
    if (debt) throw new TransferMatchError(debt);

    const mine = { account, date: row.date, recorded: row.accountId !== null };
    if (match?.transfer) {
      // The transfer already moves this money, so the transaction was counting it again.
      if (mine.recorded && account.reconciledAt && row.date <= account.reconciledAt) {
        throw new TransferMatchError(
          `${account.name} is reconciled through ${formatCalendarDate(account.reconciledAt)} with this transaction in its balance.`,
        );
      }
      await removeTransaction(tx, row);
      if (row.importFingerprint) {
        await claimTransferSide(tx, match.transfer, isIncoming(row.type), row.importFingerprint);
      }
      return match.transfer;
    }
    await removeTransaction(tx, row);
    if (match?.transaction) await removeTransaction(tx, match.transaction);
    return insertTransfer(tx, workspaceId, userId, { ...movement, fingerprint: row.importFingerprint }, mine, {
      account: other,
      date: match?.transaction?.date ?? null,
      recorded: Boolean(match?.transaction),
      fingerprint: match?.transaction?.importFingerprint ?? null,
    });
  });
}
