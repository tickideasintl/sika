import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { splitVat, STANDARD_VAT_BASIS_POINTS } from "@sika/core/vat";
import type { ApiTransaction } from "@/types";

/** Carries a sentence written for the user. */
export class VatError extends Error {}

/** What someone says about the VAT in one payment. */
export type VatChoice = "unchecked" | "none" | "standard" | "all" | "own" | "hmrc";

export interface VatDraft {
  choice: VatChoice;
  /** The VAT typed in, used only with "own". */
  own: string;
  /** The rate behind "standard", when the price it pays was agreed at another one. */
  basisPoints?: number;
}

export const UNCHECKED_VAT: VatDraft = { choice: "unchecked", own: "" };

interface PaymentAmounts {
  amount: string | number;
  /** A transfer fee is never VAT, so it is left out first. */
  fee?: string | number | null;
}

const pence = (value: string | number | null | undefined) => {
  const amount = Number(value || 0);
  return Number.isFinite(amount) && amount > 0 ? toMinorUnits(amount.toFixed(2)) : 0;
};

const mostVat = ({ amount, fee }: PaymentAmounts) => Math.max(0, pence(amount) - pence(fee));

const standardVat = (payment: PaymentAmounts, basisPoints = STANDARD_VAT_BASIS_POINTS) =>
  splitVat(mostVat(payment), "included", basisPoints).vat;

/** The VAT fields to save for a payment, or a sentence saying what is wrong. */
export function draftVat(
  draft: VatDraft,
  payment: PaymentAmounts,
): { vatAmount: number | null; vatSettlement: boolean } | { error: string } {
  const inside = (minor: number) => ({ vatAmount: fromMinorUnits(minor), vatSettlement: false });
  switch (draft.choice) {
    case "unchecked": return { vatAmount: null, vatSettlement: false };
    case "none": return inside(0);
    case "standard": return inside(standardVat(payment, draft.basisPoints));
    case "all": return inside(mostVat(payment));
    case "hmrc": return { vatAmount: fromMinorUnits(pence(payment.amount)), vatSettlement: true };
    case "own": {
      const vat = pence(draft.own);
      if (vat === 0) return { error: "Enter how much of it is VAT, or choose No VAT" };
      if (vat > mostVat(payment)) {
        return { error: pence(payment.fee) > 0
          ? "The VAT cannot be more than the payment without its fee"
          : "The VAT cannot be more than the payment" };
      }
      return inside(vat);
    }
  }
}

/** The choice that describes VAT already saved on a payment. */
export function savedVatDraft(
  payment: Pick<ApiTransaction, "amount" | "fee_amount" | "vat_amount" | "vat_settlement">,
): VatDraft {
  if (payment.vat_settlement) return { choice: "hmrc", own: "" };
  if (payment.vat_amount == null) return UNCHECKED_VAT;
  if (payment.vat_amount === 0) return { choice: "none", own: "" };
  const amounts = { amount: payment.amount, fee: payment.fee_amount };
  const vat = pence(payment.vat_amount);
  if (vat === standardVat(amounts)) return { choice: "standard", own: "" };
  if (vat === mostVat(amounts)) return { choice: "all", own: "" };
  return { choice: "own", own: payment.vat_amount.toFixed(2) };
}

/**
 * The choice to show while a saved payment is edited and nobody has touched its VAT.
 * A new total keeps the VAT already recorded, because an invoice may not follow a preset.
 */
export function keptVatDraft(payment: Parameters<typeof savedVatDraft>[0], now: PaymentAmounts): VatDraft {
  const saved = savedVatDraft(payment);
  if (saved.choice !== "standard" && saved.choice !== "all") return saved;
  const vat = draftVat(saved, now);
  return "vatAmount" in vat && vat.vatAmount === payment.vat_amount
    ? saved
    : { choice: "own", own: payment.vat_amount!.toFixed(2) };
}

/** A payment's VAT in a few words, or null when there is nothing to say about it. */
export function vatCaption(
  payment: Pick<ApiTransaction, "amount" | "date" | "type" | "vat_amount" | "vat_settlement">,
  startDate: string,
  format: (amount: number) => string,
): string | null {
  if (payment.type === "giving") return null;
  if (payment.vat_settlement) return "HMRC payment";
  if (payment.vat_amount == null) return payment.date >= startDate ? "VAT not checked" : null;
  if (payment.vat_amount === 0) return "No VAT";
  return payment.vat_amount === payment.amount ? "All VAT" : `${format(payment.vat_amount)} VAT`;
}

/** The first day of the calendar quarter. Many VAT quarters start on another month. */
export function calendarQuarterStart(date: string): string {
  const month = Number(date.slice(5, 7));
  return `${date.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
}

/** Why a workspace with VAT on cannot change currency, for the server and the settings to say alike. */
export const VAT_KEEPS_POUNDS =
  "VAT is turned on here, so this workspace has to stay in pounds. The owner can turn VAT off in Settings until a payment has VAT recorded, a project price uses it, a client's bill adds it or an invoice is recorded.";

/** VAT is offered only to businesses kept in pounds. */
export function canUseVat(workspace: { type: string; currency: string }): boolean {
  return workspace.type === "business" && workspace.currency === "GBP";
}
