"use client";

import { useId } from "react";
import { invoicedParts, uninvoiced } from "@sika/core/invoices";
import { fromMinorUnits } from "@sika/core/money";
import { FieldError } from "@/components/dashboard/projects/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { amountProblem, invoiceBooks, vatPayment } from "@/lib/invoices";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiInvoicePayment } from "@/types";

const pounds = (amount: number) => formatCurrency(amount, "GBP");

/** Amounts typed by hand, less the one for a payment that has just been ticked or cleared. */
export const withoutAmount = (amounts: Readonly<Record<string, string>>, paymentId: string) =>
  Object.fromEntries(Object.entries(amounts).filter(([id]) => id !== paymentId));

/** Payments that could go on an invoice, any number of which can be ticked, with how much of each is for it. */
export function PaymentPicker({
  label,
  payments,
  invoices,
  projectId,
  isPicked,
  onToggle,
  target = "invoice",
  matched,
  amounts,
  onAmount,
  showProblems,
}: {
  label: string;
  payments: readonly ApiInvoicePayment[];
  invoices: readonly ApiInvoice[];
  /** The invoice's project. */
  projectId: string | null;
  isPicked: (payment: ApiInvoicePayment) => boolean;
  onToggle: (payment: ApiInvoicePayment) => void;
  target?: "invoice" | "credit note";
  /** How much of each payment goes on the invoice, in pence. Left out until that is known. */
  matched?: ReadonlyMap<string, number>;
  /** Amounts typed by hand, by payment. */
  amounts: Readonly<Record<string, string>>;
  onAmount: (payment: ApiInvoicePayment, amount: string) => void;
  /** Set once someone has tried to save. Until then an empty amount is left alone. */
  showProblems: boolean;
}) {
  const labelId = useId();
  const parts = invoicedParts(invoiceBooks(invoices));
  const notes = (payment: ApiInvoicePayment) => {
    const part = parts.get(payment.id);
    return [
      formatDate(payment.date),
      projectId && payment.project_id === null ? "not on a project yet" : "",
      payment.project_id && payment.project_id !== projectId ? (projectId ? "on another project" : "on a project") : "",
      part ? `${pounds(fromMinorUnits(uninvoiced(vatPayment(payment), part).amount))} of it on no invoice` : "",
    ].filter(Boolean).join(" · ");
  };
  return (
    <div className="space-y-1.5">
      <Label id={labelId}>{label}</Label>
      <div role="group" aria-labelledby={labelId} className="space-y-1.5">
        {payments.map((payment) => {
          const picked = isPicked(payment);
          const typed = amounts[payment.id];
          const onIt = matched?.get(payment.id) ?? 0;
          const problem = typed || showProblems ? amountProblem(typed, onIt) : undefined;
          const amountId = `${labelId}-${payment.id}`;
          return (
            <div
              key={payment.id}
              className={cn(
                "rounded-xl border text-sm transition-colors",
                picked ? "border-foreground/60 bg-secondary" : "border-border/80 bg-card hover:border-foreground/20",
              )}
            >
              <label className="flex cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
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
              {picked && matched && (
                <div className="border-t border-border/60 px-3.5 py-2">
                  <div className="flex items-center gap-3">
                    <Label htmlFor={amountId} className="min-w-0 flex-1 text-xs font-normal text-muted-foreground">
                      How much of it is for this {target} (£)
                    </Label>
                    <Input
                      id={amountId}
                      type="number"
                      inputMode="decimal"
                      step="any"
                      min="0"
                      autoComplete="off"
                      className="h-9 w-28 flex-none text-right tabular-nums"
                      aria-invalid={problem ? true : undefined}
                      aria-describedby={problem ? `${amountId}-help` : undefined}
                      value={typed ?? fromMinorUnits(onIt).toFixed(2)}
                      onChange={(event) => onAmount(payment, event.target.value)}
                    />
                  </div>
                  <FieldError id={`${amountId}-help`}>{problem}</FieldError>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
