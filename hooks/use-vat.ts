"use client";

import { useWorkspace } from "@/contexts/workspace-context";

/** When VAT started counting in this workspace, or null while it is off. */
export function useVatStartDate(): string | null {
  return useWorkspace().activeWorkspace?.vat_start_date ?? null;
}
