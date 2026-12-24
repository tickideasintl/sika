"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Percent, Plus } from "lucide-react";
import { EmptyState } from "@/components/dashboard/panel";
import { PageHeader } from "@/components/dashboard/page-header";
import { HmrcPaymentDialog } from "@/components/dashboard/vat/hmrc-payment-dialog";
import { savePaymentVat, VatDialog } from "@/components/dashboard/vat/vat-dialog";
import { useVatSettingsOffered } from "@/components/dashboard/vat/vat-settings";
import { VatSettingsDialog } from "@/components/dashboard/vat/vat-settings-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { useToast } from "@/hooks/use-toast";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import { formatOriginalAmount } from "@/lib/foreign-payment";
import { formatCurrency, formatDate } from "@/lib/utils";
import { draftVat } from "@/lib/vat";
import type { ApiVatPayment, ApiVatPosition } from "@/types";

const pounds = (amount: number) => formatCurrency(Math.abs(amount), "GBP");
const signed = (amount: number) => (amount === 0 ? "" : amount < 0 ? "−" : "+") + pounds(amount);

function WorkedOut({ vat }: { vat: ApiVatPosition }) {
  const rows = [
    [
      `${vat.opening < 0 ? "HMRC owed you" : "Owed"} for earlier quarters on ${formatDate(vat.start_date)}`,
      vat.opening < 0 ? signed(vat.opening) : pounds(vat.opening),
    ],
    ["VAT in money you received", signed(vat.collected)],
    ["VAT you paid and can reclaim", signed(-vat.reclaimed)],
    ["Paid to HMRC", signed(-vat.paid_to_hmrc)],
    ...(vat.received_from_hmrc ? [["Received from HMRC", signed(vat.received_from_hmrc)]] : []),
  ];
  return (
    <Card>
      <CardHeader><CardTitle as="h2">How it is worked out</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <dl className="divide-y divide-border/60 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0">
              <dt>{label}</dt>
              <dd className="flex-none tabular-nums">{value}</dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-4 py-2.5 font-semibold">
            <dt>{vat.owed < 0 ? "HMRC owes you, roughly" : "You owe, roughly"}</dt>
            <dd className="flex-none tabular-nums">{pounds(vat.owed)}</dd>
          </div>
        </dl>
        {!vat.projects && <InvoiceNote />}
      </CardContent>
    </Card>
  );
}

const InvoiceNote = () => (
  <p className="rounded-xl border border-border/60 bg-secondary/40 p-3.5 text-[13px]">
    Unless you use HMRC&apos;s Cash Accounting Scheme, you normally owe VAT from when you invoice, even if you have not
    been paid. Sika counts it only when the money moves, so this page can show less than you owe. Work out your return
    from your invoices.
  </p>
);

function NotCountedYet({ projects }: { projects: NonNullable<ApiVatPosition["projects"]> }) {
  const labels = usePartyLabels();
  const rows = [
    [`VAT your ${labels.lowerPlural} still have to pay you`, projects.to_receive],
    ["VAT on bills you still have to pay", projects.to_reclaim],
  ] as const;
  return (
    <Card>
      <CardHeader className="flex-row items-baseline justify-between space-y-0">
        <CardTitle as="h2">Not counted yet</CardTitle>
        <span className="text-[12.5px] text-muted-foreground">from your projects</span>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="divide-y divide-border/60 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0">
              <dt>{label}</dt>
              <dd className="flex-none tabular-nums">{pounds(value)}</dd>
            </div>
          ))}
        </dl>
        <InvoiceNote />
      </CardContent>
    </Card>
  );
}

function PaymentsToCheck({
  vat,
  canEdit,
  onChanged,
}: {
  vat: ApiVatPosition;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const heading = useRef<HTMLHeadingElement>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ApiVatPayment | null>(null);

  const mark = async (payment: ApiVatPayment, choice: "none" | "standard") => {
    const vatFields = draftVat({ choice, own: "" }, { amount: payment.amount, fee: payment.fee_amount });
    if ("error" in vatFields) return;
    setSavingId(payment.id);
    try {
      await savePaymentVat(payment.id, vatFields);
      toast({
        title: "Checked",
        description: `${payment.payee || payment.category} ${
          vatFields.vatAmount ? `includes ${pounds(vatFields.vatAmount)} VAT` : "has no VAT"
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
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label={`VAT in ${name}`}>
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
      {selected && <VatDialog payment={selected} onClose={() => setSelected(null)} onSaved={onChanged} />}
    </Card>
  );
}

export function VatPage() {
  const { activeWorkspace } = useWorkspace();
  const canChangeSettings = useVatSettingsOffered();
  const { data, error, refresh } = useApiQuery<{ vat: ApiVatPosition | null }>("/api/vat");
  const [dialog, setDialog] = useState<"settings" | "hmrc" | null>(null);

  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refresh);
  }, [refresh]);

  const vat = data?.vat;
  const canEdit = activeWorkspace !== null && activeWorkspace.role !== "viewer";

  return (
    <div className="flex flex-col gap-[18px] pb-4">
      <PageHeader
        kicker="Money in & out"
        title="VAT"
        description="A guide for you, not a VAT return"
        actions={vat && canEdit ? (
          <>
            {canChangeSettings && (
              <Button type="button" size="lg" variant="outline" onClick={() => setDialog("settings")}>
                VAT settings
              </Button>
            )}
            <Button type="button" size="lg" onClick={() => setDialog("hmrc")}>
              <Plus />
              HMRC payment
            </Button>
          </>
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
      ) : !vat ? (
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
          <Card>
            <CardContent className="pt-[var(--card-padding)]">
              <p className="text-[13px] text-muted-foreground">
                {vat.owed < 0 ? "HMRC owes you, roughly" : "Set aside for VAT, roughly"}
              </p>
              <p className="mt-1 font-display text-[38px] font-semibold leading-tight tracking-[-0.03em] tabular-nums sm:text-[46px]">
                {pounds(vat.owed)}
              </p>
              <p className="mt-2 max-w-xl text-sm text-muted-foreground">
                Based on payments dated from {formatDate(vat.start_date)}, not on invoices.{" "}
                {vat.unchecked_count === 0
                  ? "Every payment has been checked."
                  : `This will change when the ${
                      vat.unchecked_count === 1 ? "payment below is" : `${vat.unchecked_count} payments below are`
                    } checked.`}
              </p>
            </CardContent>
          </Card>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-[18px] xl:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-[18px]">
              <WorkedOut vat={vat} />
              {vat.projects && <NotCountedYet projects={vat.projects} />}
            </div>
            <PaymentsToCheck vat={vat} canEdit={canEdit} onChanged={refresh} />
          </div>
        </>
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
