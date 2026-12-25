"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Percent, Plus } from "lucide-react";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { InvoiceDialogs, type OpenInvoiceDialog } from "@/components/dashboard/invoices/invoice-dialogs";
import { DoubleCountNotes, InvoicesCard, ShowAll } from "@/components/dashboard/invoices/invoices-card";
import { PartChecks } from "@/components/dashboard/invoices/part-checks";
import { EmptyState } from "@/components/dashboard/panel";
import { PageHeader } from "@/components/dashboard/page-header";
import { HmrcPaymentDialog } from "@/components/dashboard/vat/hmrc-payment-dialog";
import { VatBasisQuestion } from "@/components/dashboard/vat/vat-basis-question";
import { savePaymentVat, VatDialog, withInvoicedVat } from "@/components/dashboard/vat/vat-dialog";
import { useVatSettingsOffered } from "@/components/dashboard/vat/vat-settings";
import { VatSettingsDialog } from "@/components/dashboard/vat/vat-settings-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { useInvoices } from "@/hooks/use-invoices";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { useToast } from "@/hooks/use-toast";
import { localDateString } from "@/lib/civil-date";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import { formatOriginalAmount } from "@/lib/foreign-payment";
import { invoiceList, quarterName } from "@/lib/invoices";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { draftVat } from "@/lib/vat";
import type { ApiUncheckedPayment, ApiVatPiece, ApiVatPosition, ApiVatQuarter, InvoiceDirection } from "@/types";

const pounds = (amount: number) => formatCurrency(Math.abs(amount), "GBP");
const signed = (amount: number) => (amount === 0 ? "" : amount < 0 ? "−" : "+") + pounds(amount);
/** What no invoice covers of a payment nobody has checked. */
const unchecked = (payment: ApiUncheckedPayment) =>
  fromMinorUnits(toMinorUnits(payment.amount) - toMinorUnits(payment.invoiced_amount));

const Lines = ({ rows, total }: { rows: readonly (readonly [string, string])[]; total: readonly [string, string] }) => (
  <dl className="divide-y divide-border/60 text-sm">
    {[...rows, total].map(([label, value], index) => (
      <div
        key={label}
        className={cn("flex items-baseline justify-between gap-4 py-2.5 first:pt-0", index === rows.length && "font-semibold")}
      >
        <dt>{label}</dt>
        <dd className="flex-none tabular-nums">{value}</dd>
      </div>
    ))}
  </dl>
);

const isIn = ({ start, end }: ApiVatQuarter, date: string) => start <= date && date <= end;

function QuarterCard({ vat, credited, quarter, today, onChoose }: {
  vat: ApiVatPosition;
  /** Which way there are credit notes, whose VAT comes off the invoices in a quarter. */
  credited: ReadonlySet<InvoiceDirection>;
  quarter: ApiVatQuarter;
  today: string;
  onChoose: (end: string) => void;
}) {
  const current = isIn(quarter, today);
  const less = (direction: InvoiceDirection) => (credited.has(direction) ? ", less credit notes" : "");
  const rows = vat.basis === "invoices"
    ? [
        [`VAT on invoices you sent${less("sent")}`, signed(quarter.sales_invoiced)],
        ["VAT in money received with no invoice", signed(quarter.sales_paid)],
        [`VAT on invoices you received${less("received")}`, signed(-quarter.costs_invoiced)],
        ["VAT in payments with no invoice", signed(-quarter.costs_paid)],
      ] as const
    : [
        ["VAT in money you received", signed(quarter.sales_paid)],
        ["VAT you paid and can reclaim", signed(-quarter.costs_paid)],
      ] as const;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle as="h2">
          {current ? "This quarter" : quarter.end < today ? "Earlier quarter" : "Later quarter"}
        </CardTitle>
        <Select value={quarter.end} onValueChange={onChoose}>
          <SelectTrigger aria-label="Quarter" className="h-9 w-auto min-w-0 text-[13px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {[...vat.quarters].reverse().map((item) => (
              <SelectItem key={item.end} value={item.end}>{quarterName(item)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="space-y-1.5">
        <Lines
          rows={rows}
          total={[
            `${quarter.owed < 0 ? "HMRC owes you" : "You owe"} ${current ? "so far" : "for this quarter"}`,
            pounds(quarter.owed),
          ]}
        />
        <p className="text-xs text-muted-foreground tabular-nums">
          The return and the payment are normally due by {formatDate(quarter.due)}.
          {quarter.end < today &&
            " If something changes in a quarter you have already sent to HMRC, ask your accountant how to correct it."}
        </p>
      </CardContent>
    </Card>
  );
}

const RECENT_QUARTERS = 4;

function OwedAltogether({ vat, today }: { vat: ApiVatPosition; today: string }) {
  const recent = vat.quarters.slice(-RECENT_QUARTERS);
  const older = vat.quarters.slice(0, -RECENT_QUARTERS).reduce((sum, { owed }) => sum + toMinorUnits(owed), 0);
  const rows = [
    [
      `${vat.opening < 0 ? "HMRC owed you" : "Owed"} for quarters before ${formatDate(vat.start_date)}`,
      vat.opening < 0 ? signed(vat.opening) : pounds(vat.opening),
    ],
    ...(older ? [[`Quarters before ${quarterName(recent[0])}`, signed(fromMinorUnits(older))]] : []),
    ...recent.map((quarter) => [
      `${quarterName(quarter)}${isIn(quarter, today) ? ", so far" : ""}`, signed(quarter.owed),
    ]),
    ["Paid to HMRC", signed(-vat.paid_to_hmrc)],
    ...(vat.received_from_hmrc ? [["Received from HMRC", signed(vat.received_from_hmrc)]] : []),
  ] as [string, string][];
  return (
    <Card>
      <CardHeader><CardTitle as="h2">Owed altogether</CardTitle></CardHeader>
      <CardContent>
        <Lines rows={rows} total={[vat.owed < 0 ? "HMRC owes you, roughly" : "You owe, roughly", pounds(vat.owed)]} />
      </CardContent>
    </Card>
  );
}

function NotCountedYet({ projects, byInvoice }: { projects: NonNullable<ApiVatPosition["projects"]>; byInvoice: boolean }) {
  const labels = usePartyLabels();
  const rows = [
    [byInvoice ? "VAT on sales you have not invoiced" : `VAT your ${labels.lowerPlural} still have to pay you`, projects.to_receive],
    [byInvoice ? "VAT on bills you have not received" : "VAT on bills you still have to pay", projects.to_reclaim],
  ] as const;
  return (
    <Card>
      <CardHeader className="flex-row items-baseline justify-between space-y-0">
        <CardTitle as="h2">Not counted yet</CardTitle>
        <span className="text-[12.5px] text-muted-foreground">from your projects</span>
      </CardHeader>
      <CardContent>
        <dl className="divide-y divide-border/60 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0">
              <dt>{label}</dt>
              <dd className="flex-none tabular-nums">{pounds(value)}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

const SHOWN_PIECES = 6;

function howCounted(piece: ApiVatPiece, byInvoice: boolean) {
  if (piece.source === "payment") {
    const name = piece.is_refund ? "Refund" : "Payment";
    return byInvoice ? `${name}, no invoice` : name;
  }
  if (piece.source === "refund") return `Refund for credit note ${piece.invoice_number}`;
  if (piece.source === "early") return `Paid before invoice ${piece.invoice_number}`;
  const name = `${piece.source === "credit" ? "Credit note" : "Invoice"} ${piece.invoice_number}`;
  return piece.other_day ? `${name}, counted on this day` : name;
}

function WhatCounts({ quarter, today, byInvoice, version, onView }: {
  quarter: ApiVatQuarter;
  today: string;
  byInvoice: boolean;
  /** Changes when the figures do, so the list is read again. */
  version: ApiVatPosition;
  onView: (invoiceId: string) => void;
}) {
  const { data, error, refresh } = useApiQuery<{ pieces: ApiVatPiece[]; count: number }>(
    `/api/vat/counted?from=${quarter.start}&to=${quarter.end}`,
  );
  const [all, setAll] = useState(false);
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current !== version) refresh();
    seen.current = version;
  }, [version, refresh]);

  const pieces = data?.pieces ?? [];
  const row = (piece: ApiVatPiece) => (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{piece.name}</span>
        <span className="block text-xs text-muted-foreground">{formatDate(piece.date)} · {howCounted(piece, byInvoice)}</span>
      </span>
      <b className="flex-none text-sm font-semibold tabular-nums">{signed(piece.owed)}</b>
    </>
  );
  const rowClass = "flex w-full items-center gap-3 px-[var(--card-padding)] py-3 text-left";
  return (
    <Card>
      <CardHeader className="flex-row items-baseline justify-between space-y-0">
        <CardTitle as="h2">What counts in {isIn(quarter, today) ? "this" : "that"} quarter</CardTitle>
        <span className="text-[12.5px] text-muted-foreground tabular-nums">{data?.count}</span>
      </CardHeader>
      {pieces.length === 0 ? (
        <CardContent className="text-sm text-muted-foreground">{error ?? (data ? "Nothing yet." : "Loading…")}</CardContent>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {(all ? pieces : pieces.slice(0, SHOWN_PIECES)).map((piece, index) => (
            <li key={index}>
              {piece.invoice_id ? (
                <button
                  type="button"
                  className={cn(rowClass, "transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}
                  onClick={() => onView(piece.invoice_id!)}
                >
                  {row(piece)}
                </button>
              ) : <div className={rowClass}>{row(piece)}</div>}
            </li>
          ))}
        </ul>
      )}
      <ShowAll count={pieces.length} shown={SHOWN_PIECES} all={all} onChange={setAll} />
      {data && all && data.count > pieces.length && (
        <p className="px-[var(--card-padding)] pb-3 text-xs text-muted-foreground">Showing the newest {pieces.length}.</p>
      )}
    </Card>
  );
}

function PaymentsToCheck({
  vat,
  canEdit,
  onChanged,
  onMatch,
}: {
  vat: ApiVatPosition;
  canEdit: boolean;
  onChanged: () => void;
  onMatch: (invoiceId: string, paymentId: string) => void;
}) {
  const { toast } = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ApiUncheckedPayment | null>(null);

  const mark = async (payment: ApiUncheckedPayment, choice: "none" | "standard") => {
    const rest = draftVat({ choice, own: "" }, { amount: unchecked(payment), fee: payment.fee_amount });
    if ("error" in rest) return;
    setSavingId(payment.id);
    try {
      await savePaymentVat(payment.id, withInvoicedVat(rest, payment));
      toast({
        title: "Checked",
        description: `${payment.payee || payment.category} ${
          rest.vatAmount ? `includes ${pounds(rest.vatAmount)} VAT` : "has no VAT"
        }`,
      });
      heading.current?.focus();
      onChanged();
    } catch (error) {
      toast({
        title: "VAT not saved",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setSavingId(null);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-baseline justify-between space-y-0">
        <h2
          ref={heading}
          tabIndex={-1}
          className="font-display text-base font-semibold leading-none tracking-[-0.015em] focus-visible:outline-none"
        >
          Payments to check
        </h2>
        <span className="text-[12.5px] text-muted-foreground tabular-nums">{vat.unchecked_count}</span>
      </CardHeader>
      {vat.unchecked.length === 0 ? (
        <CardContent className="text-sm text-muted-foreground">Nothing to check.</CardContent>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {vat.unchecked.map((payment) => {
            const name = payment.payee || payment.category;
            return (
              <li
                key={payment.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-[var(--card-padding)] py-3.5"
              >
                <div className="min-w-[150px] flex-1">
                  <p className="truncate text-sm font-medium">{name}</p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {formatDate(payment.date)} · {payment.type === "income" ? "received" : "paid"}{" "}
                    {pounds(payment.amount)}
                    {payment.original_currency && payment.original_amount != null &&
                      ` (${formatOriginalAmount(payment.original_amount, payment.original_currency)})`}
                    {payment.invoiced_amount > 0 && ` · ${pounds(unchecked(payment))} of it on no invoice`}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label={`VAT in ${name}`}>
                    {payment.invoice && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        disabled={savingId !== null}
                        onClick={() => onMatch(payment.invoice!.id, payment.id)}
                      >
                        Match {invoiceList([payment.invoice])}
                      </Button>
                    )}
                    {([["none", "No VAT"], ["standard", "Includes 20%"]] as const).map(([choice, label]) => (
                      <Button
                        key={choice}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        disabled={savingId !== null}
                        onClick={() => void mark(payment, choice)}
                      >
                        {label}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      aria-label={`Other VAT choices for ${name}`}
                      disabled={savingId !== null}
                      onClick={() => setSelected(payment)}
                    >
                      Other
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {vat.unchecked_count > vat.unchecked.length && (
        <p className="border-t border-border/60 px-[var(--card-padding)] py-3 text-xs text-muted-foreground">
          Showing the newest {vat.unchecked.length}. Older ones appear as you check these.
        </p>
      )}
      {selected && <VatDialog payment={selected} invoiced={selected} onClose={() => setSelected(null)} onSaved={onChanged} />}
    </Card>
  );
}

export function VatPage() {
  const { activeWorkspace } = useWorkspace();
  const canChangeSettings = useVatSettingsOffered();
  const labels = usePartyLabels();
  const [today] = useState(() => localDateString());
  const { data, error, refresh: refreshVat } = useApiQuery<{ vat: ApiVatPosition | null }>(`/api/vat?today=${today}`);
  const { books, error: invoicesError, refresh: refreshInvoices } = useInvoices();
  const [dialog, setDialog] = useState<"settings" | "hmrc" | null>(null);
  const [invoiceDialog, setInvoiceDialog] = useState<OpenInvoiceDialog | null>(null);
  const [quarterEnd, setQuarterEnd] = useState<string | null>(null);
  const refresh = () => {
    refreshVat();
    refreshInvoices();
  };

  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refreshVat);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refreshVat);
  }, [refreshVat]);

  const vat = data?.vat;
  const byInvoice = vat?.basis === "invoices";
  const quarter = vat && (vat.quarters.find(({ end }) => end === quarterEnd)
    ?? vat.quarters.find((item) => isIn(item, today)) ?? vat.quarters[0]);
  const canEdit = activeWorkspace !== null && activeWorkspace.role !== "viewer";
  const credited = new Set(books?.invoices.filter((row) => row.credits_invoice_id).map(({ direction }) => direction));

  return (
    <div className="flex flex-col gap-[18px] pb-4">
      <PageHeader
        kicker="Money in & out"
        title="VAT"
        description="A guide for you, not a VAT return"
        actions={vat && canEdit ? (
          <div className="flex flex-wrap gap-2">
            {canChangeSettings && (
              <Button type="button" size="lg" variant="outline" onClick={() => setDialog("settings")}>
                VAT settings
              </Button>
            )}
            <Button type="button" size="lg" variant={byInvoice ? "outline" : "default"} onClick={() => setDialog("hmrc")}>
              <Plus />
              HMRC payment
            </Button>
            {byInvoice && (
              <Button
                type="button"
                size="lg"
                disabled={!books}
                onClick={() => setInvoiceDialog({ kind: "record", direction: "sent" })}
              >
                <Plus />
                Record invoice
              </Button>
            )}
          </div>
        ) : <></>}
      />

      {error ? (
        <Card>
          <EmptyState
            icon={Percent}
            title="VAT could not be loaded"
            description={error}
            action={<Button type="button" variant="outline" onClick={refresh}>Try again</Button>}
          />
        </Card>
      ) : !data ? (
        <>
          <Skeleton className="h-40 rounded-[18px]" />
          <Skeleton className="h-64 rounded-[18px]" />
        </>
      ) : !vat || !quarter ? (
        <Card>
          <EmptyState
            icon={Percent}
            title="VAT is not turned on in this workspace"
            description={canChangeSettings
              ? "Turn it on to record the VAT in payments and see roughly what to set aside."
              : "The owner of a business workspace kept in pounds can turn it on in Settings."}
            action={canChangeSettings
              ? <Button asChild variant="outline"><Link href="/dashboard/settings#vat">Open Settings</Link></Button>
              : undefined}
          />
        </Card>
      ) : (
        <>
          <VatBasisQuestion onChosen={refresh} />
          <Card>
            <CardContent className="pt-[var(--card-padding)]">
              <p className="text-[13px] text-muted-foreground">
                {vat.owed < 0 ? "HMRC owes you, roughly" : "Set aside for VAT, roughly"}
              </p>
              <p className="mt-1 font-display text-[38px] font-semibold leading-tight tracking-[-0.03em] tabular-nums sm:text-[46px]">
                {pounds(vat.owed)}
              </p>
              <p className="mt-2 max-w-xl text-sm text-muted-foreground">
                {byInvoice
                  ? `Counted by invoice date from ${formatDate(vat.start_date)}. A payment with no invoice counts on the day it moved.`
                  : `Based on payments dated from ${formatDate(vat.start_date)}.`}
                {vat.unchecked_count > 0 && ` This may change when the ${
                  vat.unchecked_count === 1 ? "payment below is" : `${vat.unchecked_count} payments below are`
                } checked.`}
              </p>
              {vat.awaiting_payment > 0 && (
                <p className="mt-2.5 max-w-xl text-sm tabular-nums">
                  <b className="font-semibold">{pounds(vat.awaiting_payment)}</b> of this is on invoices your{" "}
                  {labels.lowerPlural} have not paid yet. HMRC is owed it all the same.
                </p>
              )}
            </CardContent>
          </Card>
          {byInvoice && invoicesError && !books && (
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-[var(--card-padding)] text-sm">
                <p>Your invoices could not be loaded. {invoicesError}</p>
                <Button type="button" variant="outline" size="sm" onClick={refreshInvoices}>Try again</Button>
              </CardContent>
            </Card>
          )}
          <PartChecks canEdit={canEdit} onSaved={refresh} />
          {byInvoice && books && <DoubleCountNotes books={books} onOpen={canEdit ? setInvoiceDialog : undefined} />}
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-[18px] xl:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-[18px]">
              <QuarterCard vat={vat} credited={credited} quarter={quarter} today={today} onChoose={setQuarterEnd} />
              <OwedAltogether vat={vat} today={today} />
              {vat.projects && <NotCountedYet projects={vat.projects} byInvoice={byInvoice} />}
            </div>
            <div className="flex min-w-0 flex-col gap-[18px]">
              <PaymentsToCheck
                vat={vat}
                canEdit={canEdit}
                onChanged={refresh}
                onMatch={(id, paymentId) => setInvoiceDialog({ kind: "match", id, paymentId })}
              />
              {byInvoice && books && <InvoicesCard books={books} canEdit={canEdit} onOpen={setInvoiceDialog} />}
              <WhatCounts
                key={quarter.end}
                quarter={quarter}
                today={today}
                byInvoice={byInvoice}
                version={vat}
                onView={(id) => setInvoiceDialog({ kind: "view", id })}
              />
            </div>
          </div>
        </>
      )}

      {books && (
        <InvoiceDialogs
          open={invoiceDialog}
          books={books}
          canEdit={canEdit}
          onOpen={setInvoiceDialog}
          onSaved={refresh}
        />
      )}
      {dialog === "settings" && activeWorkspace && (
        <VatSettingsDialog workspace={activeWorkspace} onClose={() => setDialog(null)} onSaved={refresh} />
      )}
      {dialog === "hmrc" && vat && (
        <HmrcPaymentDialog position={vat} onClose={() => setDialog(null)} onSaved={refresh} />
      )}
    </div>
  );
}
