import { isOriginalCurrency } from "@sika/core/foreign-payment";

/**
 * Where a scanned total belongs. A total in another currency never fills the
 * home amount: the receipt does not say what left the account.
 */
export function scannedAmounts(
  scan: { amount?: number; currency?: string | null },
  homeCurrency: string,
): { amount: string; original: { currency: string; amount: string } | null; unreadCurrency: string | null } {
  const amount = scan.amount ? String(scan.amount) : "";
  const currency = typeof scan.currency === "string" ? scan.currency.trim().toUpperCase() : "";
  if (!currency || currency === homeCurrency) return { amount, original: null, unreadCurrency: null };
  if (!isOriginalCurrency(currency)) return { amount: "", original: null, unreadCurrency: currency };
  return { amount: "", original: { currency, amount }, unreadCurrency: null };
}

/** Why a scanned receipt's image was not stored. Absent when it was. */
export type ReceiptImageNotKept = "storage_not_configured" | "upload_failed";

export const RECEIPT_IMAGE_NOT_KEPT_NOTICE: Record<ReceiptImageNotKept, string> = {
  storage_not_configured:
    "Receipt image not kept. This server has no image storage set up, so only the details below will be saved. Keep the original if you need it.",
  upload_failed:
    "Receipt image not kept. It could not be uploaded, so only the details below will be saved. Keep the original, or scan it again later.",
};
