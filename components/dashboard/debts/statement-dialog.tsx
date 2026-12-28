"use client";

import { localDateString } from "@/lib/civil-date";
import { useMemo, useRef, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { apiFetch, useWorkspaceCurrency } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { currencyLabel } from "@/lib/currency";
import { formatCurrency } from "@/lib/utils";
import type { DebtStatementImportField, DebtStatementImportPreview } from "@/lib/debt-statement-import";
import { getReconciledPaymentShortfall, getStatementPaymentEvidence } from "@/lib/debt-statement-payments";
import type { ApiDebtPayment, ApiStatementDraft, DebtType } from "@/types";
import { PaymentsInTransactionsField } from "@/components/dashboard/debts/payments-in-transactions-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  deriveRate,
  deriveBucketRate,
  getImportedSingleInterestTotals,
  getImportedStatementReconciliation,
  getRateVariance,
  getStatementResidual,
  isResidualSignificant,
  sumInterestBreakdown,
  INTEREST_BUCKET_LABELS,
  INTEREST_BUCKET_TYPES,
  MAX_INTEREST_BUCKETS,
  type InterestBucketType,
} from "@/lib/debt-interest";

interface StatementDialogProps {
  debtId: string;
  debtType: DebtType;
  /** The debt's own setting, offered again when a statement is imported. */
  paymentsInTransactions: boolean;
  draft: ApiStatementDraft | null;
  imported: DebtStatementImportPreview | null;
  existingPeriodEnds: string[];
  /** Payments already recorded, used to preview the residual before saving. */
  payments: Pick<ApiDebtPayment, "amount" | "paid_at" | "statement_id">[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

const today = () => localDateString();

const importFieldLabels: Record<DebtStatementImportField, string> = {
  periodStart: "period start",
  periodEnd: "period end",
  statementDate: "statement date",
  dueDate: "due date",
  openingBalance: "opening balance",
  closingBalance: "closing balance",
  interestCharged: "interest charged",
  feesCharged: "fees",
  newSpending: "new spending",
  minimumPayment: "minimum payment",
  creditLimit: "credit limit",
  monthlySpendLimit: "monthly spend limit",
  paymentsAndCredits: "payments and credits",
  payments: "payments",
  credits: "credits",
  balanceSubjectToInterest: "balance subject to interest",
  principalPaid: "principal paid",
  interestPaid: "interest paid",
  apr: "APR",
};

function importNotes(imported: DebtStatementImportPreview | null) {
  if (!imported) return "";
  const { paymentsAndCredits, payments, credits, creditLimit, monthlySpendLimit } = imported.fields;
  const amounts = [
    ["Payments and credits", paymentsAndCredits],
    ["Payments", payments],
    ["Credits", credits],
    ["Credit limit", creditLimit],
    ["Monthly spend limit", monthlySpendLimit],
  ] as const;
  const notes = amounts.flatMap(([label, amount]) => amount == null ? [] : [`${label}: ${formatCurrency(amount)}`]);
  if (imported.interestCredits.length) {
    notes.push(`Interest credits: ${imported.interestCredits.map((amount) => formatCurrency(amount)).join(", ")}`);
  }
  const standaloneAprs = imported.aprs.filter((apr) =>
    !imported.interestBreakdown.some((bucket) => bucket.apr === apr),
  );
  if (standaloneAprs.length) notes.push(`APR: ${standaloneAprs.map((apr) => `${apr}%`).join(", ")}`);
  return notes.join("; ");
}

function toNumber(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number.parseFloat(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Form state for one APR line; numbers stay as input strings until submit. */
interface BucketForm {
  type: InterestBucketType;
  label: string;
  balanceSubjectToInterest: string;
  interestCharged: string;
  apr: string;
}

function emptyBucket(): BucketForm {
  return { type: "purchases", label: "", balanceSubjectToInterest: "", interestCharged: "", apr: "" };
}

/**
 * Closing a billing cycle. Everything derivable from the previous statement is
 * prefilled, so a credit card asks for three numbers: closing balance, interest,
 * and the minimum.
 */
export function StatementDialog({
  debtId,
  debtType,
  paymentsInTransactions,
  draft,
  imported,
  existingPeriodEnds,
  payments,
  open,
  onOpenChange,
  onSaved,
}: StatementDialogProps) {
  const { toast } = useToast();
  const currency = useWorkspaceCurrency();
  const [saving, setSaving] = useState(false);
  const [recordStatementPayment, setRecordStatementPayment] = useState(true);
  const [alreadyInTransactions, setAlreadyInTransactions] = useState(paymentsInTransactions);
  const [showMore, setShowMore] = useState(Boolean(imported && !imported.fields.statementDate));

  const isRevolving = debtType === "credit_card" || debtType === "overdraft";
  const extracted = imported?.fields;
  const canSplit = isRevolving || Boolean(imported?.interestBreakdown.length);
  const importedTotals = imported?.interestBreakdown.length ? sumInterestBreakdown(imported.interestBreakdown) : null;
  const importedNetTotals = imported?.interestCredits.length
    ? getImportedSingleInterestTotals(
        { interestCharged: "", balanceSubjectToInterest: "" },
        importedTotals,
        {},
        imported.interestCredits,
      )
    : null;
  const hasInterestCredits = importedNetTotals != null;
  const importedSplitConflicts = importedTotals != null && (
    (extracted?.interestCharged != null && extracted.interestCharged !== importedTotals.interestCharged) ||
    (extracted?.balanceSubjectToInterest != null && extracted.balanceSubjectToInterest !== importedTotals.balanceSubjectToInterest)
  );

  const [form, setForm] = useState(() => ({
    periodStart: extracted?.periodStart ?? (imported ? "" : draft?.period_start ?? ""),
    periodEnd: extracted?.periodEnd ?? (imported ? "" : today()),
    statementDate: extracted?.statementDate ?? (imported ? "" : today()),
    dueDate: extracted?.dueDate ?? "",
    openingBalance: String(extracted?.openingBalance ?? (imported ? "" : draft?.opening_balance ?? "")),
    closingBalance: String(extracted?.closingBalance ?? ""),
    interestCharged: String(extracted?.interestCharged ?? importedNetTotals?.interestCharged ?? ""),
    feesCharged: String(extracted?.feesCharged ?? ""),
    newSpending: String(extracted?.newSpending ?? ""),
    minimumPayment: String(extracted?.minimumPayment ?? (imported ? "" : draft?.suggested_minimum ?? "")),
    balanceSubjectToInterest: String(extracted?.balanceSubjectToInterest ?? importedNetTotals?.balanceSubjectToInterest ?? ""),
    principalPaid: String(extracted?.principalPaid ?? ""),
    interestPaid: String(extracted?.interestPaid ?? ""),
    notes: importNotes(imported),
  }));

  const set = (patch: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...patch }));
  const editedSingleTotals = useRef<Partial<Record<"interestCharged" | "balanceSubjectToInterest", boolean>>>({});
  const duplicate = Boolean(imported && existingPeriodEnds.includes(form.periodEnd));
  const canUsePeriodEnd = Boolean(imported && !extracted?.statementDate);
  const missing = imported?.missing.filter((field) => {
    if (field === "statementDate") return false;
    if (field === "creditLimit") return isRevolving && extracted?.monthlySpendLimit == null;
    if (field === "apr") return !imported.interestForecast.length;
    if (field === "newSpending" || field === "minimumPayment") return isRevolving;
    if (field === "principalPaid" || field === "interestPaid") return !isRevolving;
    if (field === "interestCharged" || field === "balanceSubjectToInterest") return !importedTotals || hasInterestCredits;
    if (field === "payments" || field === "credits") return imported.incompleteRepayments;
    if (field === "paymentsAndCredits" && imported.incompleteRepayments) return false;
    if (field === "paymentsAndCredits") return extracted?.payments == null && extracted?.credits == null;
    return true;
  });

  // Optional per-APR split. While it is on, the top-level interest and basis
  // fields become read-only totals of the lines.
  const [split, setSplit] = useState(importedTotals != null && !importedSplitConflicts && !hasInterestCredits);
  const [buckets, setBuckets] = useState<BucketForm[]>(() => imported?.interestBreakdown.length
    ? imported.interestBreakdown.map((bucket) => ({
        type: bucket.type,
        label: bucket.label ?? "",
        balanceSubjectToInterest: String(bucket.balanceSubjectToInterest),
        interestCharged: String(bucket.interestCharged),
        apr: String(bucket.apr ?? ""),
      }))
    : [emptyBucket()]);

  const setBucket = (index: number, patch: Partial<BucketForm>) =>
    setBuckets((prev) => prev.map((b, i) => (i === index ? { ...b, ...patch } : b)));

  const bucketSums = useMemo(() => {
    if (!split) return null;
    let interest = 0;
    let basis = 0;
    for (const b of buckets) {
      interest += toNumber(b.interestCharged) ?? 0;
      basis += toNumber(b.balanceSubjectToInterest) ?? 0;
    }
    return {
      interest: Math.round(interest * 100) / 100,
      basis: Math.round(basis * 100) / 100,
    };
  }, [split, buckets]);

  // Live preview of the two things the user cannot work out in their head:
  // what rate this cycle implies, and whether the figures add up.
  const preview = useMemo(() => {
    const opening = toNumber(form.openingBalance);
    const closing = toNumber(form.closingBalance);
    const chargedInterest = split ? (bucketSums?.interest ?? 0) : toNumber(form.interestCharged);
    const interest = chargedInterest ?? 0;
    const fees = toNumber(form.feesCharged) ?? 0;

    if (opening == null || closing == null || !form.periodStart || !form.periodEnd) {
      return null;
    }

    const paid = payments
      .filter((p) => p.statement_id == null && p.paid_at >= form.periodStart && p.paid_at <= form.periodEnd)
      .reduce((sum, p) => sum + p.amount, 0);

    const loan = debtType === "loan" || debtType === "mortgage"
      ? { principalPaid: toNumber(form.principalPaid), interestPaid: toNumber(form.interestPaid) }
      : undefined;
    const paymentEvidence = extracted ? getStatementPaymentEvidence(
      extracted, loan && { ...loan, interestCharged: chargedInterest },
    ) : null;
    const reconciliationInput = {
      openingBalance: opening,
      closingBalance: closing,
      interestCharged: interest,
      feesCharged: fees,
      newSpending: toNumber(form.newSpending),
      paymentsInPeriod: paid,
    };
    const residual = getStatementResidual({
      ...reconciliationInput,
      interestCharged: chargedInterest ?? paymentEvidence?.interestAdjustment ?? 0,
      paymentsInPeriod: paid + (paymentEvidence?.credits ?? 0),
    });

    return {
      rate: imported && !split && toNumber(form.interestCharged) == null ? null : deriveRate({
        openingBalance: opening,
        closingBalance: closing,
        interestCharged: interest,
        balanceSubjectToInterest: split
          ? (bucketSums?.basis ?? null)
          : toNumber(form.balanceSubjectToInterest),
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
      }),
      residual,
      residualSignificant: isResidualSignificant(residual, closing),
      paid,
      paymentEvidence,
      missingPayment: getReconciledPaymentShortfall(paymentEvidence?.amount ?? null, paid, residual),
      printed: extracted && !imported?.incompleteRepayments ? getImportedStatementReconciliation(
        { ...reconciliationInput, interestCharged: chargedInterest },
        extracted,
        loan,
      ) : null,
    };
  }, [form, payments, split, bucketSums, imported, extracted, debtType]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (duplicate) return;
    if (!form.statementDate && !canUsePeriodEnd) {
      setShowMore(true);
      toast({ title: "Statement date is required", variant: "destructive" });
      return;
    }

    const opening = toNumber(form.openingBalance);
    const closing = toNumber(form.closingBalance);
    if (opening == null || closing == null) {
      toast({
        title: "Error",
        description: "Opening and closing balance are required",
        variant: "destructive",
      });
      return;
    }

    let interestBreakdown: unknown;
    if (split) {
      const parsed = [];
      for (const [index, bucket] of buckets.entries()) {
        const basis = toNumber(bucket.balanceSubjectToInterest);
        const interest = toNumber(bucket.interestCharged);
        if (basis == null || basis < 0 || interest == null || interest < 0) {
          toast({
            title: "Error",
            description: `APR line ${index + 1} needs a balance and an interest figure`,
            variant: "destructive",
          });
          return;
        }
        parsed.push({
          type: bucket.type,
          label: bucket.label.trim() || null,
          balanceSubjectToInterest: basis,
          interestCharged: interest,
          apr: toNumber(bucket.apr),
        });
      }
      interestBreakdown = parsed;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/debts-credits/${debtId}/statements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
          statementDate: form.statementDate || form.periodEnd,
          dueDate: form.dueDate || null,
          openingBalance: opening,
          closingBalance: closing,
          interestCharged: split
            ? (bucketSums?.interest ?? 0)
            : (toNumber(form.interestCharged) ?? 0),
          feesCharged: toNumber(form.feesCharged) ?? 0,
          newSpending: isRevolving || imported ? toNumber(form.newSpending) : null,
          minimumPayment: isRevolving || imported ? toNumber(form.minimumPayment) : null,
          balanceSubjectToInterest: split
            ? (bucketSums?.basis ?? null)
            : toNumber(form.balanceSubjectToInterest),
          // Undefined while the split is off, so JSON.stringify drops the key
          // and the single-total flow sends nothing new.
          interestBreakdown,
          principalPaid: toNumber(form.principalPaid),
          interestPaid: toNumber(form.interestPaid),
          notes: form.notes || null,
          paymentEvidence: preview?.paymentEvidence ?? undefined,
          recordStatementPayment: Boolean(preview?.missingPayment && recordStatementPayment),
          paymentsInTransactions:
            alreadyInTransactions === paymentsInTransactions ? undefined : alreadyInTransactions,
        }),
      });

      toast({ title: "Success", description: "Statement recorded" });
      onOpenChange(false);
      onSaved();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to save statement";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{imported ? "Review imported statement" : "Close statement"}</DialogTitle>
          {imported && (
            <DialogDescription>
              {imported.confidence === "high"
                ? "Billing dates and balances were found. Check the figures against your statement before saving."
                : "Only part of the statement was recognized. Check the figures and enter the missing details before saving."}
            </DialogDescription>
          )}
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {imported && !imported.currency.stated && (
            <p className="rounded-xl border border-border/60 bg-muted/40 p-3 text-[12.5px]">
              This statement does not say which currency it uses. Its amounts will be read as{" "}
              <strong className="font-semibold">{currencyLabel(currency)}</strong>.
            </p>
          )}
          {(canUsePeriodEnd || Boolean(missing?.length)) && (
            <div className="space-y-1 rounded-xl border border-border/70 bg-sunken p-3 text-[12.5px] text-muted-foreground">
              {canUsePeriodEnd && (
                <p className="text-foreground">
                  No statement date found. Leave it blank to use the period end.
                </p>
              )}
              {Boolean(missing?.length) && (
                <p>
                  Not found: {missing?.map((field) => importFieldLabels[field]).join(", ")}.
                  {missing?.includes("apr") && " You can save without an APR."}
                </p>
              )}
            </div>
          )}
          {duplicate && (
            <p role="alert" className="rounded-xl border border-border/70 bg-sunken p-3 text-[12.5px] text-obligation">
              A statement already ends on this date. Check the period end before saving.
            </p>
          )}
          {importedSplitConflicts && (
            <p role="status" className="text-[12.5px] text-obligation">
              The extracted APR lines don’t match the statement totals. Check the lines before using the split.
            </p>
          )}
          {hasInterestCredits && (
            <p role="status" className="text-[12.5px] text-obligation">
              Interest credits are listed in Notes and are not included in the APR split. Check the statement’s total interest before saving.
              {!split && Number(form.interestCharged) < 0 && " This statement has a net credit. Keep the credit in Notes and enter a nonnegative interest charge."}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="st-period-start">Period start</Label>
              <Input
                id="st-period-start"
                type="date"
                value={form.periodStart}
                onChange={(e) => set({ periodStart: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="st-period-end">Period end</Label>
              <Input
                id="st-period-end"
                type="date"
                value={form.periodEnd}
                onChange={(e) => set({ periodEnd: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="st-opening">Opening balance</Label>
              <Input
                id="st-opening"
                type="number"
                step="0.01"
                value={form.openingBalance}
                onChange={(e) => set({ openingBalance: e.target.value })}
                required
              />
              {!imported && draft?.has_previous && (
                <p className="text-[11.5px] text-muted-foreground">
                  From the previous statement
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="st-closing">Closing balance</Label>
              <Input
                id="st-closing"
                type="number"
                step="0.01"
                placeholder="0.00"
                value={form.closingBalance}
                onChange={(e) => set({ closingBalance: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="st-interest">Interest charged</Label>
              <Input
                id="st-interest"
                type="number"
                min="0"
                step="0.01"
                placeholder="0.00"
                value={split ? String(bucketSums?.interest ?? 0) : form.interestCharged}
                onChange={(e) => {
                  editedSingleTotals.current.interestCharged = true;
                  set({ interestCharged: e.target.value });
                }}
                readOnly={split}
                aria-readonly={split}
                className={split ? "bg-sunken text-muted-foreground" : undefined}
              />
              {split && (
                <p className="text-[11.5px] text-muted-foreground">
                  Total of the APR lines below
                </p>
              )}
            </div>
            {isRevolving ? (
              <div className="space-y-2">
                <Label htmlFor="st-minimum">Minimum payment</Label>
                <Input
                  id="st-minimum"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  value={form.minimumPayment}
                  onChange={(e) => set({ minimumPayment: e.target.value })}
                />
                {!imported && draft?.suggested_minimum != null && (
                  <p className="text-[11.5px] text-muted-foreground">
                    Estimated from your rule
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="st-principal">Principal paid</Label>
                <Input
                  id="st-principal"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  value={form.principalPaid}
                  onChange={(e) => set({ principalPaid: e.target.value })}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="st-due">Due date</Label>
              <Input
                id="st-due"
                type="date"
                value={form.dueDate}
                onChange={(e) => set({ dueDate: e.target.value })}
              />
            </div>
            {(isRevolving || extracted?.newSpending != null) && (
              <div className="space-y-2">
                <Label htmlFor="st-spending">New spending</Label>
                <Input
                  id="st-spending"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  value={form.newSpending}
                  onChange={(e) => set({ newSpending: e.target.value })}
                />
              </div>
            )}
          </div>

          {canSplit && !split && (
            <button
              type="button"
              onClick={() => setSplit(true)}
              className="text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {imported?.interestBreakdown.length
                ? "Review extracted APR lines"
                : "Split by APR — a 0% balance transfer next to purchases, for example"}
            </button>
          )}

          {canSplit && split && (
            <div className="space-y-3 rounded-2xl border border-border/70 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12.5px] font-medium">Interest by APR line</p>
                <button
                  type="button"
                  onClick={() => {
                    if (imported && bucketSums) {
                      set(getImportedSingleInterestTotals(form, {
                        interestCharged: bucketSums.interest,
                        balanceSubjectToInterest: bucketSums.basis,
                      }, editedSingleTotals.current, imported.interestCredits));
                    }
                    setSplit(false);
                    if (!imported) setBuckets([emptyBucket()]);
                  }}
                  className="text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  Use single total
                </button>
              </div>

              {buckets.map((bucket, index) => {
                const basis = toNumber(bucket.balanceSubjectToInterest);
                const interest = toNumber(bucket.interestCharged);
                const apr = toNumber(bucket.apr);
                const rate =
                  basis != null &&
                  interest != null &&
                  form.periodStart &&
                  form.periodEnd
                    ? deriveBucketRate(
                        { balanceSubjectToInterest: basis, interestCharged: interest },
                        form.periodStart,
                        form.periodEnd,
                      )
                    : null;
                const variance = getRateVariance(rate, apr);
                return (
                  <div
                    key={index}
                    className="space-y-2 border-t border-border/60 pt-3 first:border-t-0 first:pt-0"
                  >
                    <div className="flex items-center gap-2">
                      <Select
                        value={bucket.type}
                        onValueChange={(value) =>
                          setBucket(index, { type: value as InterestBucketType })
                        }
                      >
                        <SelectTrigger
                          aria-label={`APR line ${index + 1} type`}
                          className="flex-1"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {INTEREST_BUCKET_TYPES.map((type) => (
                            <SelectItem key={type} value={type}>
                              {INTEREST_BUCKET_LABELS[type]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-8 text-muted-foreground"
                        aria-label={`Remove APR line ${index + 1}`}
                        disabled={buckets.length === 1}
                        onClick={() =>
                          setBuckets((prev) => prev.filter((_, i) => i !== index))
                        }
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                    <Input
                      placeholder="Label (optional)"
                      aria-label={`APR line ${index + 1} label`}
                      maxLength={60}
                      value={bucket.label}
                      onChange={(e) => setBucket(index, { label: e.target.value })}
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Balance"
                        aria-label={`APR line ${index + 1} balance subject to interest`}
                        value={bucket.balanceSubjectToInterest}
                        onChange={(e) =>
                          setBucket(index, { balanceSubjectToInterest: e.target.value })
                        }
                      />
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Interest"
                        aria-label={`APR line ${index + 1} interest charged`}
                        value={bucket.interestCharged}
                        onChange={(e) =>
                          setBucket(index, { interestCharged: e.target.value })
                        }
                      />
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="APR %"
                        aria-label={`APR line ${index + 1} APR`}
                        value={bucket.apr}
                        onChange={(e) => setBucket(index, { apr: e.target.value })}
                      />
                    </div>
                    {rate && (
                      <p className="text-[11.5px] tabular-nums text-muted-foreground">
                        {bucket.label.trim() || INTEREST_BUCKET_LABELS[bucket.type]} ·{" "}
                        {rate.annualisedPercent.toFixed(1)}% a year
                        {variance != null && Math.abs(variance) >= 1 && (
                          <span className="ml-1 text-obligation">
                            ({variance > 0 ? "+" : ""}
                            {variance.toFixed(1)}pts vs {apr}%)
                          </span>
                        )}
                      </p>
                    )}
                  </div>
                );
              })}

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={buckets.length >= MAX_INTEREST_BUCKETS}
                onClick={() => setBuckets((prev) => [...prev, emptyBucket()])}
              >
                <Plus className="mr-1.5 size-3.5" />
                Add line
              </Button>
            </div>
          )}

          {Boolean(imported?.interestForecast.length) && (
            <div className="space-y-1.5 rounded-2xl border border-border/70 bg-sunken p-4 text-[12.5px]">
              <p className="font-medium">Next month’s estimated interest</p>
              {imported?.interestForecast.map(({ type, balance, monthlyRate, annualRate, estimatedInterest }, index) => (
                <p key={index} className="tabular-nums text-muted-foreground">
                  {INTEREST_BUCKET_LABELS[type]}: {formatCurrency(balance)} balance · {monthlyRate}% monthly ·{" "}
                  {annualRate.toFixed(2)}% annual equivalent · {formatCurrency(estimatedInterest)} estimated interest
                </p>
              ))}
              <p className="text-muted-foreground">These estimates are not interest charged this period.</p>
            </div>
          )}

          {preview && (
            <div className="space-y-1.5 rounded-2xl border border-border/70 bg-sunken p-4">
              {preview.rate ? (
                <p className="text-[12.5px] tabular-nums">
                  <span className="text-muted-foreground">
                    {preview.rate.estimated ? "Estimated rate" : "Rate this period"}{" "}
                  </span>
                  <span className="font-semibold">
                    {preview.rate.periodRatePercent.toFixed(2)}%
                  </span>
                  <span className="text-muted-foreground">
                    {" "}
                    over {preview.rate.periodDays} days ·{" "}
                    {preview.rate.annualisedPercent.toFixed(1)}% a year
                  </span>
                </p>
              ) : (
                <p className="text-[12.5px] text-muted-foreground">
                  {imported && !split && toNumber(form.interestCharged) == null
                    ? "Enter the interest charged to calculate this period’s rate."
                    : "Rate needs a positive balance to calculate."}
                </p>
              )}

              <p className="text-[12.5px] tabular-nums text-muted-foreground">
                {formatCurrency(preview.paid)} in payments recorded in this period
              </p>

              {imported?.incompleteRepayments && (
                <p className="text-[12.5px] tabular-nums text-obligation">
                  {extracted?.payments != null && `Payments found: ${formatCurrency(extracted.payments)}. `}
                  {extracted?.credits != null && `Credits found: ${formatCurrency(extracted.credits)}. `}
                  Sika couldn’t check the balance because the repayment details are incomplete.
                </p>
              )}
              {preview.printed && (
                <>
                  <p className="text-[12.5px] tabular-nums text-muted-foreground">
                    {extracted?.payments != null && extracted.credits != null && extracted.paymentsAndCredits == null
                      ? `${formatCurrency(extracted.payments)} in payments and ${formatCurrency(extracted.credits)} in credits from the statement`
                      : `${formatCurrency(preview.printed.printedTotal)} in payments and credits from the statement`}
                  </p>
                  {preview.printed.residual === 0 ? (
                    <p className="text-[12.5px] text-muted-foreground">
                      The statement balances using its printed figures.
                    </p>
                  ) : (
                    <p className="text-[12.5px] tabular-nums text-obligation">
                      {formatCurrency(Math.abs(preview.printed.residual))} unexplained using the statement’s figures.
                    </p>
                  )}
                </>
              )}
              {preview.missingPayment > 0 && (
                <label className="flex cursor-pointer items-start gap-2 pt-1 text-[12.5px]">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-primary"
                    checked={recordStatementPayment}
                    onChange={(event) => setRecordStatementPayment(event.target.checked)}
                  />
                  <span>
                    Record {formatCurrency(preview.missingPayment)} payment from this statement
                    <span className="block text-muted-foreground">Only the amount not already recorded is added, dated at the period end.</span>
                  </span>
                </label>
              )}
              {extracted?.paymentsAndCredits != null && preview.paymentEvidence?.amount == null && (
                <p className="text-[12.5px] text-muted-foreground">
                  The statement does not separate payments from credits, so no payment will be recorded automatically.
                </p>
              )}
              {preview.residualSignificant && preview.printed?.residual === 0 &&
                !(recordStatementPayment && preview.missingPayment > 0) && (
                <p className="text-[12.5px] tabular-nums text-muted-foreground">
                  {formatCurrency(Math.abs(preview.residual))} difference against payments recorded in Sika.
                </p>
              )}
              {!imported?.incompleteRepayments && preview.residualSignificant && preview.printed?.residual !== 0 && (
                <p className="text-[12.5px] tabular-nums text-obligation">
                  {formatCurrency(Math.abs(preview.residual))} unexplained — a refund,
                  cashback, or a fee not entered. Saved either way.
                </p>
              )}
            </div>
          )}

          {imported && (
            <PaymentsInTransactionsField
              id="st-payments-in-transactions"
              debtType={debtType}
              checked={alreadyInTransactions}
              onChange={setAlreadyInTransactions}
            />
          )}

          <button
            type="button"
            onClick={() => setShowMore((v) => !v)}
            className="text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {showMore ? "Fewer fields" : "More fields"}
          </button>

          {showMore && (
            <div className="space-y-4 border-t border-border/60 pt-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="st-fees">Fees charged</Label>
                  <Input
                    id="st-fees"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={form.feesCharged}
                    onChange={(e) => set({ feesCharged: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="st-date">Statement date</Label>
                  <Input
                    id="st-date"
                    type="date"
                    value={form.statementDate}
                    onChange={(e) => set({ statementDate: e.target.value })}
                    required={!canUsePeriodEnd}
                  />
                  {canUsePeriodEnd && !form.statementDate && (
                    <p className="text-[11.5px] text-muted-foreground">Leave blank to use the period end.</p>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="st-basis">Balance subject to interest</Label>
                <Input
                  id="st-basis"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  value={
                    split ? String(bucketSums?.basis ?? 0) : form.balanceSubjectToInterest
                  }
                  onChange={(e) => {
                    editedSingleTotals.current.balanceSubjectToInterest = true;
                    set({ balanceSubjectToInterest: e.target.value });
                  }}
                  readOnly={split}
                  aria-readonly={split}
                  className={split ? "bg-sunken text-muted-foreground" : undefined}
                />
                <p className="text-[11.5px] text-muted-foreground">
                  If your statement prints this, the rate above becomes exact rather
                  than estimated. Issuers charge on an average daily balance, not the
                  closing figure.
                </p>
              </div>

              {(!isRevolving || extracted?.interestPaid != null) && (
                <div className="space-y-2">
                  <Label htmlFor="st-interest-paid">Interest paid</Label>
                  <Input
                    id="st-interest-paid"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={form.interestPaid}
                    onChange={(e) => set({ interestPaid: e.target.value })}
                  />
                </div>
              )}

              {isRevolving && extracted?.principalPaid != null && (
                <div className="space-y-2">
                  <Label htmlFor="st-principal">Principal paid</Label>
                  <Input
                    id="st-principal"
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.principalPaid}
                    onChange={(e) => set({ principalPaid: e.target.value })}
                  />
                </div>
              )}

              {!isRevolving && extracted?.minimumPayment != null && (
                <div className="space-y-2">
                  <Label htmlFor="st-minimum">Minimum payment</Label>
                  <Input
                    id="st-minimum"
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.minimumPayment}
                    onChange={(e) => set({ minimumPayment: e.target.value })}
                  />
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="st-notes">Notes</Label>
                <Input
                  id="st-notes"
                  placeholder="e.g. promotional rate ended"
                  value={form.notes}
                  onChange={(e) => set({ notes: e.target.value })}
                />
                {imported && (
                  <p className="text-[11.5px] text-muted-foreground">
                    Any payments, credits, credit limit or standalone APR shown here are notes only.
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <Button type="submit" className="flex-1" disabled={saving || duplicate}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              {saving ? "Saving..." : "Save statement"}
            </Button>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
