"use client";

import { useState } from "react";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { InvoiceForm } from "@/components/dashboard/invoices/invoice-form";
import { MatchDialog } from "@/components/dashboard/invoices/match-dialog";
import { FieldError, send, useSave } from "@/components/dashboard/projects/form-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { invoiceFigures, invoiceName } from "@/lib/invoices";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiProject, InvoiceDirection } from "@/types";

const pounds = (amount: number) => `${amount < 0 ? "−" : ""}${formatCurrency(Math.abs(amount), "GBP")}`;

export type OpenInvoiceDialog =
  | { kind: "record"; direction: InvoiceDirection }
  | { kind: "view" | "change"; id: string }
  | { kind: "match"; id: string; paymentId?: string };

/** Whichever invoice window is open, for the pages that show invoices. */
export function InvoiceDialogs({
  open,
  books,
  project,
  canEdit,
  onOpen,
  onSaved,
}: {
  open: OpenInvoiceDialog | null;
  books: InvoiceBooks;
  /** Set on a project's own page. */
  project?: ApiProject;
  canEdit: boolean;
  onOpen: (dialog: OpenInvoiceDialog | null) => void;
  onSaved: () => void;
}) {
  if (!open) return null;
  const close = () => onOpen(null);
  if (open.kind === "record") {
    return <InvoiceForm books={books} direction={open.direction} project={project} onClose={close} onSaved={onSaved} />;
  }
  const invoice = books.invoices.find(({ id }) => id === open.id);
  if (!invoice) return null;
  if (open.kind === "change") {
    return <InvoiceForm books={books} invoice={invoice} project={project} onClose={close} onSaved={onSaved} />;
  }
  if (open.kind === "match") {
    return <MatchDialog books={books} invoice={invoice} paymentId={open.paymentId} onClose={close} onSaved={onSaved} />;
  }
  return <InvoiceView books={books} invoice={invoice} canEdit={canEdit} onOpen={onOpen} onSaved={onSaved} />;
}

function Row({ label, value, total = false }: { label: string; value: string; total?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-2 first:pt-0", total && "font-semibold")}>
      <dt>{label}</dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
    </div>
  );
}

function InvoiceView({
  books,
  invoice,
  canEdit,
  onOpen,
  onSaved,
}: {
  books: InvoiceBooks;
  invoice: ApiInvoice;
  canEdit: boolean;
  onOpen: (dialog: OpenInvoiceDialog | null) => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const [deleting, setDeleting] = useState(false);
  const name = invoiceName(invoice);
  const isCredit = invoice.credits_invoice_id !== null;
  const reduces = books.invoices.find(({ id }) => id === invoice.credits_invoice_id);
  const credits = books.invoices.filter((row) => row.credits_invoice_id === invoice.id);
  const { left } = invoiceFigures(invoice, books.invoices);
  const sent = invoice.direction === "sent";
  const takeOff = async (paymentId: string) => {
    const saved = await save(() => send(`/api/invoices/${invoice.id}/payments/${paymentId}`, "DELETE"), {
      title: "Payment taken off", description: "Its VAT counts on the day it moved again.",
    });
    if (saved) onSaved();
  };
  const remove = async () => {
    const saved = await save(() => send(`/api/invoices/${invoice.id}`, "DELETE"), {
      title: "Deleted", description: "Its payments are still in Transactions.",
    });
    if (!saved) return;
    onSaved();
    onOpen(null);
  };

  return (
    <>
      {/* The question replaces the invoice while it is asked, because it would open behind it. */}
      <Dialog open={!deleting} onOpenChange={(open) => { if (!open && !saving) onOpen(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">{name}</DialogTitle>
            <DialogDescription>
              {sent ? "Sent to" : "From"} {invoice.party}{invoice.project_name && ` · ${invoice.project_name}`}
            </DialogDescription>
          </DialogHeader>
          <dl className="divide-y divide-border/60 text-sm">
            <Row label="Dated" value={formatDate(invoice.issue_date)} />
            {invoice.vat_date !== invoice.issue_date && <Row label="VAT counts on" value={formatDate(invoice.vat_date)} />}
            {invoice.cost_name && <Row label="For" value={invoice.cost_name} />}
            {reduces && <Row label="Reduces" value={invoiceName(reduces)} />}
            <Row
              label="Before VAT"
              value={pounds(fromMinorUnits(toMinorUnits(invoice.amount) - toMinorUnits(invoice.vat_amount)))}
            />
            <Row label="VAT" value={pounds(invoice.vat_amount)} />
            <Row label="Total" value={pounds(invoice.amount)} total />
          </dl>
          <section className="text-sm">
            <h3 className="mb-1 text-xs font-medium text-muted-foreground">{isCredit ? "Money paid back" : "Payments"}</h3>
            {invoice.payments.length === 0 && <p className="py-2 text-muted-foreground">Nothing yet.</p>}
            <ul className="divide-y divide-border/60">
              {invoice.payments.map((payment) => (
                <li key={payment.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="tabular-nums">
                      {pounds(payment.matched)}
                      {payment.matched < payment.amount && (
                        <span className="text-xs text-muted-foreground"> of {pounds(payment.amount)}</span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(payment.date)}
                      {sent && !isCredit && payment.date < invoice.vat_date && " · before the invoice, so its VAT counts that day"}
                    </p>
                  </div>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={saving}
                      aria-label={`Take off the payment of ${pounds(payment.matched)}`}
                      onClick={() => void takeOff(payment.id)}
                    >
                      Take off
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <dl className="divide-y divide-border/60 border-t border-border/60 pt-2">
              {credits.map((credit) => <Row key={credit.id} label={invoiceName(credit)} value={pounds(-credit.amount)} />)}
              {!isCredit && <Row label={sent ? "Still to come" : "Still to pay"} value={pounds(fromMinorUnits(left))} total />}
            </dl>
          </section>
          <FieldError>{failure ?? undefined}</FieldError>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {!isCredit && (
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => onOpen({ kind: "change", id: invoice.id })}>
                  Change
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => setDeleting(true)}>
                Delete
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={() => onOpen(null)}>
              Close
            </Button>
            {canEdit && !isCredit && left > 0 && (
              <Button type="button" className="h-11" disabled={saving} onClick={() => onOpen({ kind: "match", id: invoice.id })}>
                Match payment
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${name.charAt(0).toLowerCase()}${name.slice(1)}?`}
        description="Its payments stay in Transactions, and their VAT counts on the day they moved."
        confirmText="Delete it"
        cancelText="Keep it"
        variant="destructive"
        onConfirm={() => void remove()}
      />
    </>
  );
}
