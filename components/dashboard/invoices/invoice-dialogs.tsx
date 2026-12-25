"use client";

import { useState } from "react";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { CreditNoteForm } from "@/components/dashboard/invoices/credit-note-form";
import { InvoiceForm } from "@/components/dashboard/invoices/invoice-form";
import { MatchAmountDialog, MatchDialog } from "@/components/dashboard/invoices/match-dialog";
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
import { usePartyLabels } from "@/hooks/use-party-labels";
import { localDateString } from "@/lib/civil-date";
import {
  creditable,
  creditEffect,
  invoiceFigures,
  invoiceList,
  invoiceName,
  noClientReason,
  vatDateOf,
  vatToRepay,
} from "@/lib/invoices";
import { sumCredits } from "@/lib/rebill";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiProject, InvoiceDirection } from "@/types";

const pounds = (amount: number) => `${amount < 0 ? "−" : ""}${formatCurrency(Math.abs(amount), "GBP")}`;

export type OpenInvoiceDialog =
  | { kind: "record"; direction: InvoiceDirection }
  /** "credit" records a credit note against the invoice. */
  | { kind: "view" | "change" | "credit"; id: string }
  | { kind: "match"; id: string; paymentId?: string }
  | { kind: "amount"; id: string; paymentId: string };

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
  const reduced = books.invoices.find(({ id }) => id === invoice.credits_invoice_id);
  if (open.kind === "credit") {
    return <CreditNoteForm books={books} invoice={invoice} onClose={close} onSaved={onSaved} />;
  }
  if (open.kind === "change" && reduced) {
    return <CreditNoteForm books={books} invoice={reduced} credit={invoice} onClose={close} onSaved={onSaved} />;
  }
  if (open.kind === "amount") {
    // The window goes on showing the payment it opened for until it closes.
    if (!invoice.payments.some(({ id }) => id === open.paymentId)) return null;
    return (
      <MatchAmountDialog
        books={books}
        invoice={invoice}
        paymentId={open.paymentId}
        onClose={() => onOpen({ kind: "view", id: invoice.id })}
        onSaved={onSaved}
      />
    );
  }
  if (open.kind === "change") {
    return <InvoiceForm books={books} invoice={invoice} project={project} onClose={close} onSaved={onSaved} />;
  }
  if (open.kind === "match") {
    return <MatchDialog books={books} invoice={invoice} paymentId={open.paymentId} onClose={close} onSaved={onSaved} />;
  }
  return <InvoiceView books={books} invoice={invoice} canEdit={canEdit} onOpen={onOpen} onSaved={onSaved} />;
}

function Row({ label, value, total = false, onOpen }: { label: string; value: string; total?: boolean; onOpen?: () => void }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-2 first:pt-0", total && "font-semibold")}>
      <dt>
        {onOpen ? (
          <button
            type="button"
            className="rounded text-left font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onOpen}
          >
            {label}
          </button>
        ) : label}
      </dt>
      <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
    </div>
  );
}

/** Says what a credit note you sent does to what the client owes. */
function ClientEffect({ credit, reduces, canEdit }: { credit: ApiInvoice; reduces: ApiInvoice; canEdit: boolean }) {
  const labels = usePartyLabels();
  const { credited, refunded } = sumCredits([creditEffect(credit)]);
  const paidBack = credit.payments.reduce((sum, { matched }) => sum + toMinorUnits(matched), 0);
  const partly = paidBack > toMinorUnits(refunded);
  const name = credit.client_name;
  const text = !name
    ? noClientReason(reduces, labels.lowerSingular)
    : credit.billed_costs_amount === null
      ? `It does not say whether it is for costs you bill ${name}, so what they owe has not gone down.${canEdit ? " Choose Change to say." : ""}`
      : credited === 0
        ? `It is not for costs you bill ${name}, so what they owe stays the same.`
        : `It takes ${pounds(credited)} off what ${name} owes${refunded > 0 ? `, less ${partly ? `${pounds(refunded)} of the ${pounds(fromMinorUnits(paidBack))}` : `the ${pounds(refunded)}`} you paid back` : ""}.`;
  return <p role="note" className="rounded-xl border border-border/60 bg-secondary/40 p-3.5 text-[13px] tabular-nums">{text}</p>;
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
  const labels = usePartyLabels();
  const [deleting, setDeleting] = useState(false);
  const name = invoiceName(invoice);
  const isCredit = invoice.credits_invoice_id !== null;
  const reduces = books.invoices.find(({ id }) => id === invoice.credits_invoice_id);
  const credits = books.invoices.filter((row) => row.credits_invoice_id === invoice.id);
  const { left, refundDue } = invoiceFigures(invoice, books.invoices);
  const sent = invoice.direction === "sent";
  const toRepay = vatToRepay(invoice, books.invoices, localDateString());
  const view = (id: string) => onOpen({ kind: "view", id });
  const takeOff = async (paymentId: string) => {
    const saved = await save(() => send(`/api/invoices/${invoice.id}/payments/${paymentId}`, "DELETE"), {
      title: `${isCredit ? "Refund" : "Payment"} taken off`,
      description: isCredit
        ? "Match it again if it was the refund. Otherwise its VAT comes off twice."
        : "Its VAT counts on the day it moved again.",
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
            {vatDateOf(invoice) !== invoice.issue_date && (
              <Row label={isCredit ? "VAT comes off on" : "VAT counts on"} value={formatDate(vatDateOf(invoice))} />
            )}
            {invoice.cost_name && <Row label="For" value={invoice.cost_name} />}
            {sent && !isCredit && <Row label={labels.singular} value={invoice.client_name ?? "Not linked"} />}
            <Row
              label="Before VAT"
              value={pounds(fromMinorUnits(toMinorUnits(invoice.amount) - toMinorUnits(invoice.vat_amount)))}
            />
            <Row label="VAT" value={pounds(invoice.vat_amount)} />
            <Row label="Total" value={pounds(invoice.amount)} total />
            {reduces && <Row label={`Reduces ${invoiceList([reduces])}`} value={pounds(reduces.amount)} onOpen={() => view(reduces.id)} />}
          </dl>
          {sent && reduces && <ClientEffect credit={invoice} reduces={reduces} canEdit={canEdit} />}
          {toRepay > 0 && (
            <p role="note" className="rounded-xl border border-obligation/60 bg-obligation-surface p-3.5 text-[13px] tabular-nums">
              <b className="font-semibold">Unpaid for more than 6 months.</b> You may have to pay back the{" "}
              {pounds(fromMinorUnits(toRepay))} of VAT you reclaimed on {invoice.payments.length > 0 ? "the unpaid part" : "it"},
              until you pay the supplier. The 6 months run from the due date if that is later. Ask your accountant.
              Sika&apos;s figures do not include this. If you have paid, match the payment.
            </p>
          )}
          <section className="text-sm">
            <h3 className="mb-1 text-xs font-medium text-muted-foreground">{isCredit ? "Money paid back" : "Payments"}</h3>
            {invoice.payments.length === 0 && (
              <p className="py-2 text-muted-foreground">
                {isCredit && refundDue === 0 ? "None. It comes off the bill." : "Nothing yet."}
              </p>
            )}
            <ul className="divide-y divide-border/60">
              {invoice.payments.map((payment) => (
                <li key={payment.id} className="flex flex-wrap items-center gap-x-1 gap-y-1 py-2">
                  <div className="min-w-[150px] flex-1">
                    <p className="tabular-nums">
                      {pounds(payment.matched)}
                      {payment.matched < payment.amount && (
                        <span className="text-xs text-muted-foreground"> of {pounds(payment.amount)}</span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(payment.date)}
                      {sent && !isCredit && payment.date < invoice.vat_date && " · before the invoice, so its VAT counts that day"}
                      {isCredit && " · its VAT comes off that day"}
                    </p>
                  </div>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={saving}
                      aria-label={`Change how much of the payment of ${pounds(payment.amount)} is for this`}
                      onClick={() => onOpen({ kind: "amount", id: invoice.id, paymentId: payment.id })}
                    >
                      Change
                    </Button>
                  )}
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
              {credits.map((credit) => (
                <Row key={credit.id} label={invoiceName(credit)} value={pounds(-credit.amount)} onOpen={() => view(credit.id)} />
              ))}
              {credits.flatMap((credit) => credit.payments).map((refund) => (
                <Row key={refund.id} label={`Paid back ${formatDate(refund.date)}`} value={pounds(refund.matched)} />
              ))}
              {!isCredit && refundDue === 0 && (
                <Row label={sent ? "Still to come" : "Still to pay"} value={pounds(fromMinorUnits(left))} total />
              )}
              {refundDue > 0 && (
                <Row label={sent ? "Still to pay back" : "Still to get back"} value={pounds(fromMinorUnits(refundDue))} total />
              )}
            </dl>
            {!isCredit && refundDue > 0 && (
              <p className="pt-1 text-xs text-muted-foreground">
                If it paid for another invoice, change the amount above and match the rest there.
              </p>
            )}
          </section>
          <FieldError>{failure ?? undefined}</FieldError>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => onOpen({ kind: "change", id: invoice.id })}>
                Change
              </Button>
              {sent && !isCredit && !invoice.client_name && !invoice.project_id && (
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => onOpen({ kind: "change", id: invoice.id })}>
                  Link a {labels.lowerSingular}
                </Button>
              )}
              {!isCredit && creditable(invoice, books.invoices).amount > 0 && (
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => onOpen({ kind: "credit", id: invoice.id })}>
                  Add credit note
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
            {canEdit && left > 0 && (
              <Button type="button" className="h-11" disabled={saving} onClick={() => onOpen({ kind: "match", id: invoice.id })}>
                Match {isCredit ? "refund" : "payment"}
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
