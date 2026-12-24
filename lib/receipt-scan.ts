/** Why a scanned receipt's image was not stored. Absent when it was. */
export type ReceiptImageNotKept = "storage_not_configured" | "upload_failed";

export const RECEIPT_IMAGE_NOT_KEPT_NOTICE: Record<ReceiptImageNotKept, string> = {
  storage_not_configured:
    "Receipt image not kept. This server has no image storage set up, so only the details below will be saved. Keep the original if you need it.",
  upload_failed:
    "Receipt image not kept. It could not be uploaded, so only the details below will be saved. Keep the original, or scan it again later.",
};
