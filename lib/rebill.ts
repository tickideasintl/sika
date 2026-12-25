/**
 * Recovery arithmetic for costs carried on someone else's behalf.
 *
 * ## The stance
 *
 * A recovered cost is still an expense, and its recovery is still income. Sika
 * never nets them in the ledger: totals, budgets and CSV export see both sides
 * in full. Netting happens only in the client view and in the overhead split on
 * Reports. This is the same discipline as the debt-interest rule in
 * `lib/db/analytics.ts` §4 — do not "simplify" it by subtracting a recovery
 * from an expense total.
 *
 * ## Why recovery accrues on payment, not on schedule
 *
 * A client owes you for a cost once you have actually paid it. A domain that
 * renews in November is not owed in August, so expected recovery accumulates
 * over payment logs rather than over scheduled cycles. That also makes the
 * figure immune to a bill whose amount moved between cycles: what you paid is
 * what you are owed.
 *
 * ## Why VAT is a choice on each cost
 *
 * HMRC separates a recharge, which must carry VAT whether or not you paid any, from a
 * disbursement paid as the client's agent, which passes on exactly what you paid and
 * carries none. Nothing in the payment says which it is. A cost nobody has chosen for
 * is billed as what was paid, which is what Sika did before it asked.
 * https://www.gov.uk/guidance/vat-costs-or-disbursements-passed-to-customers
 */

import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { splitVat, STANDARD_VAT_BASIS_POINTS, type VatMode } from "@sika/core/vat";

export type RebillMode = "none" | "at_cost" | "fixed" | "bundled";

export const REBILL_MODES: readonly RebillMode[] = [
  "none",
  "at_cost",
  "fixed",
  "bundled",
] as const;

/** Modes that expect money back on a line of their own. */
const RECOVERABLE_MODES: readonly RebillMode[] = ["at_cost", "fixed"] as const;

/**
 * True when this mode expects a separate recovery.
 *
 * `bundled` is deliberately excluded: a retainer already covers it, so counting
 * it again would report a leak that does not exist.
 */
export function expectsRecovery(mode: RebillMode): boolean {
  return RECOVERABLE_MODES.includes(mode);
}

/** True when the cost belongs to someone else, whatever the recovery terms. */
export function isPassThrough(mode: RebillMode): boolean {
  return mode !== "none";
}

export interface RebillShape {
  rebillMode: RebillMode;
  clientId: string | null;
  rebillAmount: number | null;
}

/**
 * A rebill combination that cannot mean anything.
 *
 * Its own class rather than a plain Error so the API layer can answer 400 by
 * type instead of sniffing the message for a substring — the message is written
 * for the user and is free to change.
 */
export class RebillShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RebillShapeError";
  }
}

/**
 * The invariants the database CHECK constraints also enforce, checked in the
 * service layer so the user gets a sentence rather than a constraint name.
 *
 * Kept in both places on purpose: the CHECKs are the backstop against a bad
 * write from anywhere, and these are the message.
 */
export function assertRebillShape(shape: RebillShape): void {
  if (shape.rebillMode !== "none" && !shape.clientId) {
    throw new RebillShapeError(
      "A rebilled cost needs a client — choose one, or set it back to your own overhead",
    );
  }
  if (shape.rebillMode === "fixed" && shape.rebillAmount == null) {
    throw new RebillShapeError("A fixed rebill needs the amount you charge for it");
  }
}

/**
 * A rebill amount only means something on a `fixed` line, so it is dropped
 * everywhere else rather than rejected.
 *
 * Silently correcting rather than erroring is the house style — the same choice
 * the debt statements make when a client's interest total disagrees with its own
 * APR lines. It keeps a mode change from failing on a value the form had no
 * reason to clear.
 */
export function normaliseRebillAmount(
  mode: RebillMode,
  rebillAmount: number | null | undefined,
): number | null {
  if (mode !== "fixed") return null;
  return rebillAmount ?? null;
}

/**
 * What one payment of this cost is expected to bring back.
 *
 * `at_cost` uses the amount actually paid rather than the scheduled amount, so
 * a bill that went up recovers what it really cost.
 */
export function expectedRecoveryForPayment(
  mode: RebillMode,
  amountPaid: number,
  rebillAmount: number | null,
): number {
  if (mode === "at_cost") return amountPaid;
  if (mode === "fixed") return rebillAmount ?? 0;
  return 0;
}

/** How VAT works on the client's bill for a cost. A null mode means nobody has chosen. */
export interface RebillVat {
  vatMode: VatMode | null;
  /** Set with `plus` and `included`. */
  vatRateBasisPoints: number | null;
}

export const NO_REBILL_VAT: RebillVat = { vatMode: null, vatRateBasisPoints: null };

/**
 * The VAT choice that fits the terms. A retainer bills nothing of its own, and what a
 * cost comes to at cost has no VAT inside it yet, so a price that included VAT becomes
 * a cost plus VAT.
 */
export function normaliseRebillVat(mode: RebillMode, vat: RebillVat): RebillVat {
  if (!expectsRecovery(mode) || vat.vatMode === null) return NO_REBILL_VAT;
  if (vat.vatMode === "none") return { vatMode: "none", vatRateBasisPoints: null };
  return mode === "at_cost" ? { ...vat, vatMode: "plus" } : vat;
}

/** True when the bill depends on the VAT in each payment, so it is not known before one is made. */
export function addsVatToCost(mode: RebillMode, vat: RebillVat): boolean {
  return mode === "at_cost" && vat.vatMode === "plus";
}

/** One cost fronted for a client, already reduced to what the rollup needs. */
export interface FrontedPayment {
  amountPaid: number;
  rebillMode: RebillMode;
  rebillAmount: number | null;
  /** VAT you reclaim inside what was paid. Null means nobody has checked, which counts as none. */
  vatPaid?: number | null;
  vat?: RebillVat;
  refunded?: RefundedPart;
}

/** The part of a payment that paid a client back for a credit note, and the VAT in it. It is never billed to them. */
export interface RefundedPart {
  amount: number;
  vat: number;
}

export const isAllRefund = ({ amountPaid, refunded }: Pick<FrontedPayment, "amountPaid" | "refunded">) =>
  !!refunded && refunded.amount >= amountPaid;

/** The payment without what went back to the client, which leaves the cost itself. */
export function withoutRefund<Payment extends FrontedPayment>(payment: Payment): Payment {
  const { amountPaid, vatPaid, refunded } = payment;
  if (!refunded) return payment;
  const less = (whole: number, part: number) =>
    fromMinorUnits(Math.max(0, toMinorUnits(whole.toFixed(2)) - toMinorUnits(part.toFixed(2))));
  return {
    ...payment, amountPaid: less(amountPaid, refunded.amount), vatPaid: vatPaid == null ? vatPaid : less(vatPaid, refunded.vat),
  };
}

/** What the client owes for one cost, and the VAT in it. The VAT is null when nobody has said. */
export interface Bill {
  total: number;
  vat: number | null;
}

export function billFor(payment: FrontedPayment): Bill {
  const { amountPaid, rebillMode, rebillAmount, vatPaid, vat = NO_REBILL_VAT } = withoutRefund(payment);
  const asPaid = expectedRecoveryForPayment(rebillMode, amountPaid, rebillAmount);
  if (!expectsRecovery(rebillMode) || vat.vatMode === null) return { total: asPaid, vat: null };
  // VAT you reclaim costs you nothing, so a recharge starts from what is left.
  const reclaimed = addsVatToCost(rebillMode, vat) ? toMinorUnits(vatPaid ?? 0) : 0;
  const split = splitVat(toMinorUnits(asPaid.toFixed(2)) - reclaimed, vat.vatMode, vat.vatRateBasisPoints ?? 0);
  return { total: fromMinorUnits(split.gross), vat: fromMinorUnits(split.vat) };
}

/**
 * What one cycle is expected to bring back, with VAT. Null when nothing is billed for it,
 * or when the bill waits for the VAT in the payment (`addsVatToCost`).
 */
export function expectedPerCycle(
  mode: RebillMode,
  amount: number,
  rebillAmount: number | null,
  vat: RebillVat,
): number | null {
  if (!expectsRecovery(mode) || addsVatToCost(mode, vat)) return null;
  return billFor({ amountPaid: amount, rebillMode: mode, rebillAmount, vat }).total;
}

/** The VAT choice while a form is open. */
export interface RebillVatDraft {
  mode: VatMode | "unset";
  /** A percentage. */
  rate: string;
}

/**
 * Where a cost newly billed to a client starts. HMRC treats it as a recharge, which
 * carries VAT, unless every condition for a disbursement is met.
 */
export const RECHARGE_VAT: RebillVatDraft = { mode: "plus", rate: String(STANDARD_VAT_BASIS_POINTS / 100) };

export const savedRebillVat = (row: {
  rebill_vat_mode: VatMode | null;
  rebill_vat_rate_basis_points: number | null;
}): RebillVatDraft => ({
  mode: row.rebill_vat_mode ?? "unset",
  rate: String((row.rebill_vat_rate_basis_points ?? STANDARD_VAT_BASIS_POINTS) / 100),
});

/** The choice a draft stands for on these terms. */
export const draftRebillVat = (mode: RebillMode, draft: RebillVatDraft): RebillVat =>
  normaliseRebillVat(mode, {
    vatMode: draft.mode === "unset" ? null : draft.mode,
    vatRateBasisPoints: Math.round(Number(draft.rate) * 100),
  });

/** The fields to save for a draft. */
export function rebillVatFields(mode: RebillMode, draft: RebillVatDraft) {
  const { vatMode, vatRateBasisPoints } = draftRebillVat(mode, draft);
  return { rebillVatMode: vatMode, rebillVatRateBasisPoints: vatRateBasisPoints };
}

/** A transaction tagged straight to a client. */
export interface TaggedPayment {
  amount: number;
  vatAmount?: number | null;
  /** Only on an expense. */
  vat?: RebillVat;
  /** Only on an expense. */
  refunded?: RefundedPart;
}

/** A credit note you sent, as far as it concerns the costs billed to a client. */
export interface ClientCredit {
  id: string;
  number: string;
  invoiceNumber: string;
  /** The date on it. */
  date: string;
  amount: number;
  vat: number;
  /** How much of it is for costs billed to them. Null when nobody has said, which counts as none. */
  billedCosts: number | null;
  /** What was paid back for it, oldest first. */
  refunds: readonly CreditRefund[];
}

export interface CreditRefund {
  paymentId: string;
  date: string;
  amount: number;
}

/**
 * The refunds that undo what a credit note took off the client's total. A credit note can
 * also be for something the total never held, such as a project's price. A refund counts
 * towards that part first, so the total falls by the billed part or by what was not paid
 * back, whichever is less.
 */
export function refundsOffTotal({ amount, billedCosts, refunds }: Pick<ClientCredit, "amount" | "billedCosts" | "refunds">): CreditRefund[] {
  let other = toMinorUnits(amount) - toMinorUnits(billedCosts ?? 0);
  return refunds.flatMap((refund) => {
    const paid = toMinorUnits(refund.amount);
    const rest = Math.max(0, paid - other);
    other = Math.max(0, other - paid);
    return rest > 0 ? [{ ...refund, amount: fromMinorUnits(rest) }] : [];
  });
}

/** What credit notes take off a client's total, and how much of that was then paid back. */
export function sumCredits(credits: readonly Pick<ClientCredit, "amount" | "billedCosts" | "refunds">[]): Pick<ClientAccount, "credited" | "refunded"> {
  let credited = 0;
  let refunded = 0;
  for (const credit of credits) {
    credited += credit.billedCosts ?? 0;
    for (const { amount } of refundsOffTotal(credit)) refunded += amount;
  }
  return { credited: round2(credited), refunded: round2(refunded) };
}

export interface ClientAccount {
  /** What they were charged, before credit notes. */
  expected: number;
  /** What credit notes took off it. */
  credited: number;
  /** The part of that paid back in cash, which no longer lowers what they owe. */
  refunded: number;
  received: number;
}

export interface ClientBalance {
  /** Below zero when they have paid more than they owe. */
  balance: number;
  /** What they still owe, never below zero. */
  outstanding: number;
  /** What they have paid beyond what they owe. It can hold a retainer or other work, not only money to pay back. */
  paidAhead: number;
  /** The part of `paidAhead` that is there because of credit notes, so it is owed to them. */
  owedBack: number;
  /** What credit notes take off beyond everything charged, so they may be for something else. */
  overCredited: number;
}

/** What a client owes. Every screen and the statement take the figure from here. */
export function clientBalance({ expected, credited, refunded, received }: ClientAccount): ClientBalance {
  const off = round2(credited - refunded);
  const balance = round2(expected - off - received);
  const paidAhead = Math.max(0, -balance);
  return {
    balance,
    outstanding: Math.max(0, balance),
    paidAhead,
    // Someone who has paid nothing is owed nothing back. Their credit waits for the next cost.
    owedBack: Math.max(0, Math.min(paidAhead, off, round2(received - refunded))),
    overCredited: Math.max(0, round2(off - expected)),
  };
}

export interface ClientRollupInput {
  /** Payments logged against this client's recurring outgoings. */
  payments: readonly FrontedPayment[];
  /**
   * Expense transactions tagged directly to this client. Treated as recoverable
   * at cost so Fronted and Expected recovery stay aligned for people you pay
   * expenses for outside a settled recurring occurrence.
   */
  taggedExpenses: readonly TaggedPayment[];
  /** Income transactions tagged to this client. */
  taggedIncome: readonly TaggedPayment[];
  /** Credit notes you sent them. */
  credits?: readonly ClientCredit[];
}

export interface ClientRollup {
  /** Everything paid out on this client's behalf, with any VAT in it. */
  fronted: number;
  /** Everything received from them, with any VAT in it. */
  received: number;
  /** What the fronted costs were supposed to bring back, with the VAT you charge. */
  expectedRecovery: number;
  /** The VAT known to be in `expectedRecovery`. */
  expectedVat: number;
  /** What credit notes took off `expectedRecovery`, which does not have it taken off. */
  credited: number;
  /** The part of `credited` paid back in cash, so it no longer lowers what they owe. */
  refunded: number;
  /** What credit notes leave you owing them, because they have already paid it. */
  owedBack: number;
  /** What credit notes take off beyond everything billed to them. */
  overCredited: number;
  /** Whether any cost billed to them has a VAT choice. */
  hasVatChoice: boolean;
  /**
   * The shortfall after credit notes, floored at zero. Cumulative rather than per-month so a
   * November renewal settled in December never reads as a leak that later
   * heals itself — only a persistent gap shows.
   */
  notYetRecovered: number;
  /**
   * Received minus fronted. Negative means this client is costing you money. Once a cost
   * has a VAT choice, both sides leave out their VAT, because that part is HMRC's. Until
   * then the VAT stays in, so choosing is the only thing that moves the figure.
   */
  margin: number;
}

export function rollUpClient(input: ClientRollupInput): ClientRollup {
  const costs: FrontedPayment[] = [
    ...input.payments,
    ...input.taggedExpenses.map(({ amount, vatAmount, vat, refunded }): FrontedPayment => (
      { amountPaid: amount, rebillMode: "at_cost", rebillAmount: null, vatPaid: vatAmount, vat, refunded }
    )),
  ];
  let fronted = 0;
  let expectedRecovery = 0;
  let expectedVat = 0;
  let hasVatChoice = false;
  // VAT received less VAT paid out, which is owed to HMRC and not kept.
  let vatKept = 0;

  for (const cost of costs) {
    const bill = billFor(cost);
    fronted += cost.amountPaid;
    expectedRecovery += bill.total;
    expectedVat += bill.vat ?? 0;
    hasVatChoice ||= bill.vat !== null;
    vatKept -= cost.vatPaid ?? 0;
  }

  let received = 0;
  for (const { amount, vatAmount } of input.taggedIncome) {
    received += amount;
    vatKept += vatAmount ?? 0;
  }

  const credit = sumCredits(input.credits ?? []);
  const { outstanding, owedBack, overCredited } = clientBalance({ expected: expectedRecovery, received, ...credit });
  return {
    fronted: round2(fronted),
    received: round2(received),
    expectedRecovery: round2(expectedRecovery),
    expectedVat: round2(expectedVat),
    ...credit,
    owedBack,
    overCredited,
    hasVatChoice,
    notYetRecovered: outstanding,
    margin: round2(received - fronted - (hasVatChoice ? vatKept : 0)),
  };
}

export interface RollupTotals {
  fronted: number;
  received: number;
  notYetRecovered: number;
  owedBack: number;
  margin: number;
  monthlyFronted: number;
}

/**
 * Add up rollups that have already been computed per client.
 *
 * Summing the rows rather than re-querying is what keeps a header figure from
 * disagreeing with the list beneath it. Note `notYetRecovered` is summed after
 * each client's own floor, so a client who has overpaid does not cancel out
 * another client's genuine shortfall. What you owe clients is summed on its own for the
 * same reason.
 */
export function sumRollups(
  rows: readonly (ClientRollup & { monthlyFronted?: number })[],
): RollupTotals {
  let fronted = 0;
  let received = 0;
  let notYetRecovered = 0;
  let owedBack = 0;
  let margin = 0;
  let monthlyFronted = 0;

  for (const row of rows) {
    fronted += row.fronted;
    received += row.received;
    notYetRecovered += row.notYetRecovered;
    owedBack += row.owedBack;
    margin += row.margin;
    monthlyFronted += row.monthlyFronted ?? 0;
  }

  return {
    fronted: round2(fronted),
    received: round2(received),
    notYetRecovered: round2(notYetRecovered),
    owedBack: round2(owedBack),
    margin: round2(margin),
    monthlyFronted: round2(monthlyFronted),
  };
}

export interface WorkspaceCostSplit {
  /** Costs nobody else pays for — the true price of running the workspace. */
  overhead: number;
  /** Costs fronted for someone, whatever the recovery terms. */
  passThrough: number;
  /** Money received from clients. */
  recovered: number;
  /**
   * What the workspace actually costs to run: its own overhead plus whatever
   * of the pass-through never came back. Never negative — a client who has
   * overpaid does not make your overhead cheaper.
   */
  netCost: number;
}

export function splitWorkspaceCosts(input: {
  overhead: number;
  passThrough: number;
  recovered: number;
}): WorkspaceCostSplit {
  const unrecovered = Math.max(0, input.passThrough - input.recovered);
  return {
    overhead: round2(input.overhead),
    passThrough: round2(input.passThrough),
    recovered: round2(input.recovered),
    netCost: round2(input.overhead + unrecovered),
  };
}

/** Currency arithmetic accumulates float error; every exported total rounds. */
function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
