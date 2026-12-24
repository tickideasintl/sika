import { toMinorUnits } from "./money";

/** How a price was quoted. "plus" adds VAT on top; "included" already has it inside. */
export type VatMode = "none" | "plus" | "included";

/** 20%, in hundredths of a percent. */
export const STANDARD_VAT_BASIS_POINTS = 2000;

export interface VatSplit {
  /** What you keep, or what it costs you. */
  net: number;
  vat: number;
  /** What moves through the bank. */
  gross: number;
}

/**
 * Split a price or payment into the part that is yours and the part that is VAT.
 * Works in pence and rounds once, with halves going up.
 */
export function splitVat(typed: number, mode: VatMode, basisPoints: number): VatSplit {
  if (!Number.isSafeInteger(typed) || typed < 0) throw new RangeError("Invalid minor-unit amount");
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0) throw new RangeError("Invalid VAT rate");
  if (mode === "none") return { net: typed, vat: 0, gross: typed };
  const divisor = BigInt(mode === "plus" ? 10_000 : 10_000 + basisPoints);
  const two = BigInt(2);
  const vat = Number((BigInt(typed) * BigInt(basisPoints) * two + divisor) / (divisor * two));
  return mode === "plus"
    ? { net: typed, vat, gross: typed + vat }
    : { net: typed - vat, vat, gross: typed };
}

/**
 * A payment split by the VAT recorded in it. VAT nobody has checked counts as none.
 * A payment to or from HMRC is all VAT, so nothing of it is yours.
 */
export function splitPayment(amount: string | number, vatAmount: string | number | null | undefined): VatSplit {
  const gross = toMinorUnits(amount);
  const vat = vatAmount == null ? 0 : toMinorUnits(vatAmount);
  return { net: gross - vat, vat, gross };
}

/** Pence, all from payments dated on or after the day VAT started counting. */
export interface VatTotals {
  /** Owed on that day for earlier quarters. Below zero when HMRC owed you. */
  opening: number;
  /** VAT in money received. */
  collected: number;
  /** VAT in money paid, leaving out payments to HMRC. */
  reclaimed: number;
  paidToHmrc: number;
  receivedFromHmrc: number;
}

/** Roughly what is owed to HMRC. Below zero when HMRC owes you. */
export function vatOwed(totals: VatTotals): number {
  return totals.opening + totals.collected - totals.reclaimed - totals.paidToHmrc + totals.receivedFromHmrc;
}
