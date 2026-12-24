"use client";

import { useEffect } from "react";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import type { ApiInvoices } from "@/types";

/** Whether VAT counts by invoice date here, which is the only time invoices are used. */
export function useCountsByInvoice(): boolean {
  const { activeWorkspace } = useWorkspace();
  return activeWorkspace?.vat_start_date != null && activeWorkspace.vat_basis === "invoices";
}

/** Every invoice in the workspace. Undefined while loading, or when invoices are not used. */
export function useInvoices() {
  const used = useCountsByInvoice();
  const { data, error, refresh } = useApiQuery<ApiInvoices>(used ? "/api/invoices" : null);
  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refresh);
  }, [refresh]);
  return { used, books: data?.vat ? { ...data, vat: data.vat } : undefined, error, refresh };
}

/** Invoices that have loaded in a workspace that uses them. */
export type InvoiceBooks = NonNullable<ReturnType<typeof useInvoices>["books"]>;
