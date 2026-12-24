"use client";

import { useState } from "react";
import { ChevronRight, FileText, Plus, TriangleAlert } from "lucide-react";
import { fromMinorUnits } from "@sika/core/money";
import type { OpenInvoiceDialog } from "@/components/dashboard/invoices/invoice-dialogs";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { localDateString } from "@/lib/civil-date";
import { invoiceFigures, invoiceList, invoiceName, invoicePaymentType, vatToRepay } from "@/lib/invoices";
import { moneyTypeTone } from "@/lib/money-type";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { ApiDoubleCount, ApiInvoice } from "@/types";

const SHOWN = 6;
const pounds = (amount: number) => formatCurrency(amount, "GBP");

/** Says that an invoice and its payment are not matched, and offers to. */
export function DoubleCountNote({
  item,
  invoice,
  onMatch,
}: {
  item: ApiDoubleCount;
  invoice: ApiInvoice;
  /** Left out for viewers. */
  onMatch?: () => void;
}) {
  const received = invoicePaymentType(invoice) === "income";
  const many = item.payments > 1;
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-obligation/60 bg-obligation-surface p-3.5 text-[13px]">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none text-obligation" />
      <div className="min-w-0 space-y-2">
        <p className="tabular-nums">
          <b className="font-semibold">{pounds(item.vat)} of VAT may be {invoice.credits_invoice_id ? "taken off" : "counted"} twice.</b>{" "}
          {received ? `${item.payee} paid you` : `You paid ${item.payee}`} {pounds(item.amount)}{" "}
          {many ? `in ${item.payments} payments up to` : "on"} {formatDate(item.date)}, and {invoiceList([invoice])}{" "}
          {invoice.credits_invoice_id ? "takes it off too" : "counts too"}.
        </p>
        {onMatch && <Button type="button" variant="outline" size="sm" onClick={onMatch}>Match them</Button>}
      </div>
    </div>
  );
}

/** Every warning about invoices whose payments are not on them. */
export function DoubleCountNotes({
  books,
  invoices = books.invoices,
  onOpen,
}: {
  books: InvoiceBooks;
  /** Only these, when a page shows some of them. */
  invoices?: readonly ApiInvoice[];
  onOpen?: (dialog: OpenInvoiceDialog) => void;
}) {
  return books.double_counts.map((item) => {
    const invoice = invoices.find(({ id }) => id === item.invoice_id);
    return invoice && (
      <DoubleCountNote
        key={item.invoice_id}
        item={item}
        invoice={invoice}
        onMatch={onOpen && (() => onOpen({ kind: "match", id: invoice.id }))}
      />
    );
  });
}

function InvoiceRow({ invoice, books, showProject, onView }: {
  invoice: ApiInvoice;
  books: InvoiceBooks;
  showProject: boolean;
  onView: () => void;
}) {
  const figures = invoiceFigures(invoice, books.invoices);
  const [left, paid, refundDue] = [figures.left, figures.paid, figures.refundDue].map(fromMinorUnits);
  const sent = invoice.direction === "sent";
  const isCredit = invoice.credits_invoice_id !== null;
  const tone = moneyTypeTone(sent ? "income" : "expense");
  const goesBack = refundDue > 0 && `${pounds(refundDue)} still to ${sent ? "pay" : "get"} back`;
  const state = isCredit
    ? [`Takes ${pounds(invoice.vat_amount)} off the VAT`, goesBack].filter(Boolean).join(", ")
    : goesBack || (left === 0
      ? "Nothing left to pay"
      : `${paid ? `${pounds(paid)} paid, ` : ""}${pounds(left)} still to ${sent ? "come" : "pay"}`);
  const toRepay = vatToRepay(invoice, books.invoices, localDateString()) > 0;
  return (
    <li>
      <button
        type="button"
        onClick={onView}
        className="flex w-full items-center gap-3 px-[var(--card-padding)] py-3 text-left transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className={cn("flex size-7 flex-none items-center justify-center rounded-lg", tone.surface, tone.text)}>
          <FileText className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-medium">{invoiceName(invoice)} · {invoice.party}</span>
          <span className="block text-xs text-muted-foreground tabular-nums">
            {sent ? "Sent" : "Received, dated"} {formatDate(invoice.issue_date)}
            {showProject && invoice.project_name && ` · ${invoice.project_name}`}
            {invoice.cost_name && ` · ${invoice.cost_name}`}
          </span>
          <span className={cn("block text-xs tabular-nums", goesBack || (left > 0 && !isCredit) ? "text-obligation" : "text-muted-foreground")}>
            {state}
          </span>
          {toRepay && (
            <span className="block text-xs text-obligation">
              Unpaid for more than 6 months, so you may have to pay the VAT back
            </span>
          )}
        </span>
        <span className="flex-none text-right tabular-nums">
          <span className="block text-sm font-semibold">{isCredit && "−"}{pounds(invoice.amount)}</span>
          <span className="block text-xs text-muted-foreground">
            {invoice.vat_amount ? `${pounds(invoice.vat_amount)} is VAT` : "no VAT"}
          </span>
        </span>
        <ChevronRight aria-hidden className="size-4 flex-none text-muted-foreground" />
      </button>
    </li>
  );
}

/** Invoices, newest first. */
export function InvoicesCard({
  books,
  projectId,
  canEdit,
  onOpen,
}: {
  books: InvoiceBooks;
  /** Only this project's. */
  projectId?: string;
  canEdit: boolean;
  onOpen: (dialog: OpenInvoiceDialog) => void;
}) {
  const [all, setAll] = useState(false);
  const invoices = projectId ? books.invoices.filter((invoice) => invoice.project_id === projectId) : books.invoices;
  const warned = projectId !== undefined && books.double_counts.some(({ invoice_id }) =>
    invoices.some(({ id }) => id === invoice_id));
  const today = localDateString();
  // The oldest come last, and those are the ones whose VAT may have to go back.
  const first = invoices.filter((invoice, index) => index < SHOWN || vatToRepay(invoice, books.invoices, today) > 0);
  const shown = all ? invoices : first;
  return (
    <Card>
      <CardHeader className="flex-row items-baseline justify-between gap-4 space-y-0">
        <CardTitle as="h2">Invoices</CardTitle>
        <span className="text-right text-[12.5px] text-muted-foreground tabular-nums">
          {projectId ? "VAT counts by their date" : invoices.length}
        </span>
      </CardHeader>
      {warned && (
        <div className="space-y-2.5 px-[var(--card-padding)] pb-4">
          <DoubleCountNotes books={books} invoices={invoices} onOpen={canEdit ? onOpen : undefined} />
        </div>
      )}
      {invoices.length === 0 ? (
        <p className="px-[var(--card-padding)] pb-4 text-sm text-muted-foreground">
          None yet. Record the invoices you send and receive, and Sika counts their VAT on the right day.
        </p>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {shown.map((invoice) => (
            <InvoiceRow
              key={invoice.id}
              invoice={invoice}
              books={books}
              showProject={!projectId}
              onView={() => onOpen({ kind: "view", id: invoice.id })}
            />
          ))}
        </ul>
      )}
      <ShowAll count={invoices.length} shown={first.length} all={all} onChange={setAll} />
      {canEdit && (
        <div className="flex flex-wrap gap-2 border-t border-border/60 px-[var(--card-padding)] py-4">
          {(["sent", "received"] as const).map((direction) => (
            <Button key={direction} type="button" variant="outline" onClick={() => onOpen({ kind: "record", direction })}>
              <Plus />
              Invoice {direction}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}

export function ShowAll({ count, shown, all, onChange }: {
  count: number;
  shown: number;
  all: boolean;
  onChange: (all: boolean) => void;
}) {
  if (count <= shown) return null;
  return (
    <div className="border-t border-border/60 px-[var(--card-padding)] py-2.5">
      <button
        type="button"
        className="min-h-8 rounded text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onChange(!all)}
      >
        {all ? "Show fewer" : `Show all ${count}`}
      </button>
    </div>
  );
}
