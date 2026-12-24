"use client";

import { formatCalendarDate, localDateString } from "@/lib/civil-date";
import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  FileText,
  Loader2,
  Plus,
  Receipt,
  Trash2,
  Upload,
} from "lucide-react";
import { apiFetch, useApiQuery } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/lib/utils";
import { getUtilisation, INTEREST_BUCKET_LABELS } from "@/lib/debt-interest";
import type { DebtStatementImportPreview } from "@/lib/debt-statement-import";
import type {
  ApiDebtCredit,
  ApiDebtPayment,
  ApiDebtStatement,
  ApiFinancialAccount,
  ApiStatementDraft,
  DebtType,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, SectionHeading, StatTile } from "@/components/dashboard/panel";
import { BalanceLogSection } from "@/components/dashboard/debts/balance-log-section";
import { StatementDialog } from "@/components/dashboard/debts/statement-dialog";
import { StatementImportDialog } from "@/components/dashboard/debts/statement-import-dialog";

const DEBT_TYPE_LABELS: Record<DebtType, string> = {
  credit_card: "Credit Card",
  loan: "Loan",
  mortgage: "Mortgage",
  overdraft: "Overdraft",
  other: "Other",
};

// The last track holds the row's icon buttons: delete, plus the expand toggle
// on statements with a per-APR split. Two 32px buttons need 64px, and a
// narrower track flex-shrinks them under the 24px target-size floor.
const STATEMENT_COLUMNS =
  "minmax(0,1.3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.1fr) minmax(0,1fr) 76px";

function ordinal(day: number) {
  if (day >= 11 && day <= 13) return "th";
  switch (day % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

function formatPeriod(start: string, end: string) {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const fromLabel = formatCalendarDate(start, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const toLabel = formatCalendarDate(end, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return `${fromLabel} – ${toLabel}`;
}

export function DebtDetail({ debtId }: { debtId: string }) {
  const { toast } = useToast();

  const debtQuery = useApiQuery<{ debt: ApiDebtCredit }>(`/api/debts-credits/${debtId}`);
  const statementsQuery = useApiQuery<{
    statements: ApiDebtStatement[];
    draft: ApiStatementDraft;
  }>(`/api/debts-credits/${debtId}/statements`);
  const paymentsQuery = useApiQuery<{ payments: ApiDebtPayment[] }>(
    `/api/debts-credits/${debtId}/payments`,
  );
  const accountsQuery = useApiQuery<{ accounts: ApiFinancialAccount[] }>(
    "/api/financial-accounts?includeInactive=true",
  );

  const [statementOpen, setStatementOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [statementImport, setStatementImport] = useState<DebtStatementImportPreview | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [recordingPaymentFor, setRecordingPaymentFor] = useState<string | null>(null);
  // Statements with a per-APR split can expand to show each line.
  const [expandedStatements, setExpandedStatements] = useState<Record<string, boolean>>({});
  const toggleExpanded = (id: string) =>
    setExpandedStatements((prev) => ({ ...prev, [id]: !prev[id] }));

  const debt = debtQuery.data?.debt;
  const linkedAccount = accountsQuery.data?.accounts.find(
    (account) => account.id === debt?.financial_account_id,
  );
  const statements = statementsQuery.data?.statements ?? [];
  const payments = paymentsQuery.data?.payments ?? [];

  const refreshAll = () => {
    debtQuery.refresh();
    statementsQuery.refresh();
    paymentsQuery.refresh();
  };

  const recordStatementPayment = async (statementId: string) => {
    setRecordingPaymentFor(statementId);
    try {
      const { id } = await apiFetch<{ id: string | null }>(`/api/debts-credits/${debtId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statementId }),
      });
      toast({ title: id ? "Payment recorded" : "No matching payment left to record" });
      refreshAll();
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to record payment",
        variant: "destructive",
      });
    } finally {
      setRecordingPaymentFor(null);
    }
  };

  if (debtQuery.loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (debtQuery.error || !debt) {
    return (
      <Card>
        <CardContent className="p-0">
          <EmptyState
            icon={FileText}
            title="Debt not found"
            description={debtQuery.error ?? "It may have been deleted."}
            action={
              <Button variant="outline" size="sm" asChild>
                <Link href="/dashboard/debts">Back to debts</Link>
              </Button>
            }
          />
        </CardContent>
      </Card>
    );
  }

  const utilisation = getUtilisation(debt.current_balance, debt.credit_limit);
  const latest = statements[0];

  // Interest is the cost of carrying this debt. It is not added to expenses
  // anywhere — the payment, or the transactions that record it, already is — so
  // it only ever appears on its own line.
  const interestTotal = statements.reduce(
    (sum, s) => sum + s.interest_charged + s.fees_charged,
    0,
  );

  const ratedStatements = statements.filter((s) => s.rate !== null);
  const averageRate =
    ratedStatements.length > 0
      ? ratedStatements.reduce((sum, s) => sum + (s.rate?.annualised_percent ?? 0), 0) /
        ratedStatements.length
      : null;

  return (
    <>
      <div>
        <Link
          href="/dashboard/debts"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          Debts &amp; credit
        </Link>
        <h1 className="mt-2 font-display text-[27px] font-semibold tracking-[-0.02em]">
          {debt.name}
        </h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {DEBT_TYPE_LABELS[debt.debt_type]}
          {debt.lender && ` · ${debt.lender}`}
          {debt.financial_account_id &&
            ` · linked to ${linkedAccount?.name ?? "liability account"}`}
          {debt.payment_day_of_month != null &&
            ` · pays on the ${debt.payment_day_of_month}${ordinal(debt.payment_day_of_month)}`}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatTile
          label="Balance"
          value={formatCurrency(debt.current_balance)}
          tone="text-obligation"
        />
        <StatTile
          label={debt.credit_limit != null ? "Utilisation" : "Credit limit"}
          value={
            utilisation != null
              ? `${Math.round(utilisation)}%`
              : debt.credit_limit != null
                ? formatCurrency(debt.credit_limit)
                : "—"
          }
          note={
            debt.credit_limit != null
              ? `of ${formatCurrency(debt.credit_limit)}`
              : undefined
          }
        />
        <StatTile
          label="APR as advertised"
          value={debt.interest_rate != null ? `${debt.interest_rate}%` : "—"}
          note={
            latest?.rate
              ? `${latest.rate.annualised_percent.toFixed(1)}% implied last cycle`
              : undefined
          }
        />
        <StatTile
          label="Cost of borrowing"
          value={formatCurrency(interestTotal)}
          note={
            averageRate != null
              ? `${averageRate.toFixed(1)}% average`
              : "No statements yet"
          }
        />
      </div>

      <div>
        <SectionHeading
          title="Statements"
          aside={
            statements.length > 0
              ? `${statements.length} recorded`
              : undefined
          }
        />
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3.5">
            <CardTitle>Billing cycles</CardTitle>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                <Upload className="mr-1.5 size-3.5" />
                Import statement
              </Button>
              <Button size="sm" onClick={() => {
                setStatementImport(null);
                setStatementOpen(true);
              }}>
                <Plus className="mr-1.5 size-3.5" />
                Close statement
              </Button>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {statementsQuery.loading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            ) : statements.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No statements recorded"
                description="Record a billing cycle to see the interest charged and the rate it implies."
              />
            ) : (
              <>
                <div
                  className="hidden gap-x-4 border-t border-border/60 px-5 py-2.5 text-[11.5px] uppercase tracking-[0.06em] text-muted-foreground sm:grid sm:px-6"
                  style={{ gridTemplateColumns: STATEMENT_COLUMNS }}
                >
                  <span>Period</span>
                  <span className="text-right">Closing</span>
                  <span className="text-right">Interest</span>
                  <span className="text-right">Rate</span>
                  <span className="text-right">Minimum</span>
                  <span />
                </div>

                <ul>
                  {statements.map((statement) => (
                    <li key={statement.id}>
                      <div
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-border/60 px-5 py-3.5 sm:px-6"
                        style={{ gridTemplateColumns: undefined }}
                      >
                        <div
                          className="col-span-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 sm:grid-cols-[var(--cols)]"
                          style={
                            { "--cols": STATEMENT_COLUMNS } as React.CSSProperties
                          }
                        >
                          <div className="min-w-0">
                            <p className="truncate text-[13.5px] font-medium">
                              {formatPeriod(statement.period_start, statement.period_end)}
                            </p>
                            {statement.due_date && (
                              <p className="truncate text-[11.5px] text-muted-foreground">
                                Due{" "}
                                {formatCalendarDate(statement.due_date, {
                                  day: "numeric",
                                  month: "short",
                                })}
                              </p>
                            )}
                          </div>

                          <span className="text-right text-sm font-semibold tabular-nums text-obligation sm:col-auto">
                            {formatCurrency(statement.closing_balance)}
                          </span>

                          <span className="hidden text-right text-[13px] tabular-nums sm:block">
                            {statement.interest_charged > 0
                              ? formatCurrency(statement.interest_charged)
                              : "—"}
                          </span>

                          <span className="hidden text-right text-[13px] tabular-nums sm:block">
                            {statement.rate ? (
                              <>
                                {statement.rate.period_rate_percent.toFixed(2)}%
                                <span className="ml-1 text-[11px] text-muted-foreground">
                                  {statement.rate.estimated ? "est." : "exact"}
                                </span>
                              </>
                            ) : (
                              "—"
                            )}
                          </span>

                          <span className="hidden text-right text-[13px] tabular-nums sm:block">
                            {statement.minimum_payment != null
                              ? formatCurrency(statement.minimum_payment)
                              : "—"}
                          </span>

                          <span className="col-span-2 flex justify-end sm:col-auto">
                            {statement.interest_breakdown && (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-8 text-muted-foreground"
                                aria-label={`${expandedStatements[statement.id] ? "Hide" : "Show"} APR lines for ${formatPeriod(statement.period_start, statement.period_end)}`}
                                aria-expanded={!!expandedStatements[statement.id]}
                                onClick={() => toggleExpanded(statement.id)}
                              >
                                <ChevronDown
                                  className={`size-3.5 transition-transform ${expandedStatements[statement.id] ? "rotate-180" : ""}`}
                                />
                              </Button>
                            )}
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8 text-destructive hover:text-destructive"
                              aria-label={`Delete statement for ${formatPeriod(statement.period_start, statement.period_end)}`}
                              onClick={async () => {
                                if (!confirm("Delete this statement?")) return;
                                try {
                                  await apiFetch(
                                    `/api/debts-credits/${debtId}/statements/${statement.id}`,
                                    { method: "DELETE" },
                                  );
                                  toast({ title: "Deleted", description: "Statement removed" });
                                  refreshAll();
                                } catch (error: unknown) {
                                  toast({
                                    title: "Error",
                                    description:
                                      error instanceof Error
                                        ? error.message
                                        : "Failed to delete",
                                    variant: "destructive",
                                  });
                                }
                              }}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </span>
                        </div>

                        {/* Columns hidden above sm, restated so nothing is lost. */}
                        <p className="col-span-2 text-[11.5px] tabular-nums text-muted-foreground sm:hidden">
                          {statement.interest_charged > 0
                            ? `${formatCurrency(statement.interest_charged)} interest`
                            : "No interest"}
                          {statement.rate &&
                            ` · ${statement.rate.period_rate_percent.toFixed(2)}% ${
                              statement.rate.estimated ? "est." : "exact"
                            }`}
                          {statement.minimum_payment != null &&
                            ` · ${formatCurrency(statement.minimum_payment)} min`}
                          {statement.interest_breakdown &&
                            ` · ${statement.interest_breakdown.length} rates`}
                        </p>

                        {statement.rate && statement.advertised_apr != null && (
                          <p className="col-span-2 text-[11.5px] tabular-nums text-muted-foreground">
                            {statement.rate.annualised_percent.toFixed(1)}% a year against{" "}
                            {statement.advertised_apr}% on file
                            {Math.abs(
                              statement.rate.annualised_percent - statement.advertised_apr,
                            ) >= 1 && (
                              <span className="ml-1 text-obligation">
                                (
                                {statement.rate.annualised_percent >
                                statement.advertised_apr
                                  ? "+"
                                  : ""}
                                {(
                                  statement.rate.annualised_percent -
                                  statement.advertised_apr
                                ).toFixed(1)}
                                pts)
                              </span>
                            )}
                          </p>
                        )}

                        {statement.payment_to_record > 0 ? (
                          <div className="col-span-2 flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11.5px] tabular-nums text-muted-foreground">
                              {formatCurrency(statement.payment_to_record)} payment not yet recorded
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={recordingPaymentFor !== null}
                              onClick={() => recordStatementPayment(statement.id)}
                            >
                              {recordingPaymentFor === statement.id ? "Recording…" : "Record payment"}
                            </Button>
                          </div>
                        ) : statement.residual_significant && (
                          <p className="col-span-2 text-[11.5px] tabular-nums text-obligation">
                            {formatCurrency(Math.abs(statement.residual))} unexplained
                            against the figures recorded
                          </p>
                        )}

                        {statement.interest_breakdown &&
                          expandedStatements[statement.id] && (
                            <ul className="col-span-2 space-y-1 border-t border-border/40 pt-2">
                              {statement.interest_breakdown.map((bucket, index) => (
                                <li
                                  key={index}
                                  className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] tabular-nums text-muted-foreground"
                                >
                                  <span className="font-medium text-foreground">
                                    {bucket.label ?? INTEREST_BUCKET_LABELS[bucket.type]}
                                  </span>
                                  <span>
                                    {formatCurrency(bucket.interest_charged)} interest on{" "}
                                    {formatCurrency(bucket.balance_subject_to_interest)}
                                  </span>
                                  {bucket.rate && (
                                    <span>
                                      · {bucket.rate.annualised_percent.toFixed(1)}% a year
                                    </span>
                                  )}
                                  {bucket.apr != null && <span>· {bucket.apr}% APR</span>}
                                  {bucket.rate_variance != null &&
                                    Math.abs(bucket.rate_variance) >= 1 && (
                                      <span className="text-obligation">
                                        ({bucket.rate_variance > 0 ? "+" : ""}
                                        {bucket.rate_variance.toFixed(1)}pts)
                                      </span>
                                    )}
                                </li>
                              ))}
                            </ul>
                          )}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-[18px] lg:grid-cols-2">
        <div>
          <SectionHeading title="Payments" />
          <Card className="overflow-hidden">
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5 sm:px-6">
                <div className="space-y-1">
                  <CardTitle>What you have paid</CardTitle>
                  {debt.payments_in_transactions && (
                    <p className="text-[12.5px] text-muted-foreground">
                      Already in your transactions, so not added to your spending again.
                    </p>
                  )}
                </div>
                <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
            <CardHeader className="flex flex-row justify-end pt-0 pb-3.5">
              <Button size="sm" variant="outline" onClick={() => setPaymentOpen(true)}>
                <Plus className="mr-1.5 size-3.5" />
                Record
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {payments.length === 0 ? (
                <EmptyState
                  icon={Receipt}
                  title="No payments recorded"
                  description={
                    debt.payments_in_transactions
                      ? "Payments here are left out of your spending."
                      : "Payments count as expenses in your reports."
                  }
                />
              ) : (
                <ul>
                  {payments.slice(0, 8).map((payment) => (
                    <li
                      key={payment.id}
                      className="flex items-center gap-3.5 border-t border-border/60 px-5 py-3 sm:px-6"
                    >
                      <CalendarDays className="size-3.5 flex-none text-muted-foreground" />
                      <span className="flex-1 text-[12.5px] text-muted-foreground tabular-nums">
                        {formatCalendarDate(payment.paid_at)}
                        {payment.notes && (
                          <span className="ml-2 text-foreground">{payment.notes}</span>
                        )}
                      </span>
                      <span className="text-sm font-semibold tabular-nums">
                        {formatCurrency(payment.amount)}
                      </span>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8 text-destructive hover:text-destructive"
                        aria-label={`Delete payment of ${formatCurrency(payment.amount)}`}
                        onClick={async () => {
                          try {
                            await apiFetch(
                              `/api/debts-credits/${debtId}/payments/${payment.id}`,
                              { method: "DELETE" },
                            );
                            toast({ title: "Deleted", description: "Payment removed" });
                            refreshAll();
                          } catch (error: unknown) {
                            toast({
                              title: "Error",
                              description:
                                error instanceof Error ? error.message : "Failed to delete",
                              variant: "destructive",
                            });
                          }
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
            </details>
          </Card>
        </div>

        <div>
          <SectionHeading title="Balance history" />
          <Card>
            <CardContent className="pt-5">
              <BalanceLogSection debtId={debtId} onChanged={refreshAll} />
            </CardContent>
          </Card>
        </div>
      </div>

      {importOpen && (
        <StatementImportDialog
          debtId={debtId}
          onClose={() => setImportOpen(false)}
          onPreview={(preview) => {
            setStatementImport(preview);
            setImportOpen(false);
            setStatementOpen(true);
          }}
        />
      )}

      {statementOpen && (
        <StatementDialog
          debtId={debtId}
          debtType={debt.debt_type}
          paymentsInTransactions={debt.payments_in_transactions}
          draft={statementsQuery.data?.draft ?? null}
          imported={statementImport}
          existingPeriodEnds={statements.map((statement) => statement.period_end)}
          payments={payments}
          open={statementOpen}
          onOpenChange={setStatementOpen}
          onSaved={refreshAll}
        />
      )}

      <PaymentDialog
        debtId={debtId}
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        onSaved={refreshAll}
      />
    </>
  );
}

function PaymentDialog({
  debtId,
  open,
  onOpenChange,
  onSaved,
}: {
  debtId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState("");
  const [paidAt, setPaidAt] = useState(localDateString());
  const [notes, setNotes] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseFloat(amount);
    if (Number.isNaN(parsed) || parsed <= 0) {
      toast({
        title: "Error",
        description: "Enter a payment amount",
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/debts-credits/${debtId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: parsed, paidAt, notes: notes || null }),
      });
      toast({ title: "Success", description: "Payment recorded" });
      setAmount("");
      setNotes("");
      onOpenChange(false);
      onSaved();
    } catch (error: unknown) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to record payment",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record a payment</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="pay-amount">Amount</Label>
            <Input
              id="pay-amount"
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pay-date">Date paid</Label>
            <Input
              id="pay-date"
              type="date"
              value={paidAt}
              onChange={(e) => setPaidAt(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pay-notes">Notes (optional)</Label>
            <Input
              id="pay-notes"
              placeholder="e.g. cleared the statement"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <div className="flex gap-2 pt-2">
            <Button type="submit" className="flex-1" disabled={saving}>
              {saving ? "Saving..." : "Record payment"}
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
