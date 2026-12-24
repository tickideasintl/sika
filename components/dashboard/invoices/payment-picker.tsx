"use client";

import { useId } from "react";
import { invoicedParts, uninvoiced } from "@sika/core/invoices";
import { fromMinorUnits } from "@sika/core/money";
import { Label } from "@/components/ui/label";
import { invoiceBooks, vatPayment } from "@/lib/invoices";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiInvoicePayment } from "@/types";

const pounds = (amount: number) => formatCurrency(amount, "GBP");

/** Payments that could go on an invoice, any number of which can be ticked. */
export function PaymentPicker({
  label,
  payments,
  invoices,
  projectId,
  isPicked,
  onToggle,
}: {
  label: string;
  payments: readonly ApiInvoicePayment[];
  invoices: readonly ApiInvoice[];
  /** The invoice's project. */
  projectId: string | null;
  isPicked: (payment: ApiInvoicePayment) => boolean;
  onToggle: (payment: ApiInvoicePayment) => void;
}) {
  const labelId = useId();
  const parts = invoicedParts(invoiceBooks(invoices));
  const notes = (payment: ApiInvoicePayment) => {
    const part = parts.get(payment.id);
    return [
      formatDate(payment.date),
      projectId && payment.project_id === null ? "not on a project yet" : "",
      payment.project_id && payment.project_id !== projectId ? "on another project" : "",
      part ? `${pounds(fromMinorUnits(uninvoiced(vatPayment(payment), part).amount))} of it on no invoice` : "",
    ].filter(Boolean).join(" · ");
  };
  return (
    <div className="space-y-1.5">
      <Label id={labelId}>{label}</Label>
      <div role="group" aria-labelledby={labelId} className="space-y-1.5">
        {payments.map((payment) => {
          const picked = isPicked(payment);
          return (
            <label
              key={payment.id}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring",
                picked ? "border-foreground/60 bg-secondary" : "border-border/80 bg-card hover:border-foreground/20",
              )}
            >
              <input
                type="checkbox"
                className="size-[18px] flex-none accent-primary focus-visible:outline-none"
                checked={picked}
                onChange={() => onToggle(payment)}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{payment.payee || payment.client_name || payment.category}</span>
                <span className="block text-xs text-muted-foreground">{notes(payment)}</span>
              </span>
              <span className="flex-none text-right tabular-nums">
                <span className="block font-semibold">{pounds(payment.amount)}</span>
                <span className="block text-xs text-muted-foreground">
                  {payment.vat_amount === null
                    ? "VAT not checked"
                    : payment.vat_amount ? `${pounds(payment.vat_amount)} is VAT` : "no VAT"}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
