"use client";

import { useVatStartDate } from "@/hooks/use-vat";

/** Says so wherever totals still count VAT. Nothing shows while VAT is off. */
export function VatIncludedNote() {
  if (!useVatStartDate()) return null;
  return (
    <p className="rounded-xl border border-border/60 bg-secondary/40 px-4 py-3 text-sm">
      These figures include VAT, and count payments to and from HMRC.
    </p>
  );
}
