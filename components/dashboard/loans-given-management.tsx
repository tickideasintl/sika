"use client";

import { formatCalendarDate, localDateString } from "@/lib/civil-date";
import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Plus,
  Edit2,
  Trash2,
  HandCoins,
  Clock,
  CalendarDays,
  History,
  Loader2,
  ChevronRight,
  AlertTriangle,
} from "lucide-react";
import { useApiQuery, apiFetch } from "@/hooks/use-api";
import type { ApiLoanGiven, LoanStatus } from "@/types";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/lib/utils";
import {
  bucketLoans,
  loanStatusFilters,
  parseLoanStatusFilter,
  summariseWrittenOffLoan,
  type LoanStatusFilter,
} from "@/lib/loans-given-view";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { LoanFormFields, type LoanFormData } from "./loans/loan-form-fields";
import { StatTile } from "@/components/dashboard/panel";

const STATUS_CONFIG: Record<LoanStatus, { label: string; color: string; bg: string }> = {
  active: {
    label: "Active",
    color: "text-foreground",
    bg: "bg-muted",
  },
  partially_repaid: {
    label: "Partially Repaid",
    color: "text-obligation",
    bg: "bg-obligation-surface",
  },
  fully_repaid: {
    label: "Fully Repaid",
    color: "text-foreground",
    bg: "bg-muted",
  },
  defaulted: {
    label: "Written off",
    color: "text-muted-foreground",
    bg: "bg-muted",
  },
};

interface LoansGivenResponse {
  loans: ApiLoanGiven[];
  total_lent: number;
  /** Principal only. Interest is reported separately so neither figure lies. */
  total_outstanding: number;
  active_count: number;
  total_interest_outstanding: number;
}

// ─── Main Component ──────────────────────────────────────────────────────────

export function LoansGivenManagement() {
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const statusFilter = parseLoanStatusFilter(searchParams.get("status"));
  const {
    data,
    loading,
    error,
    refresh,
  } = useApiQuery<LoansGivenResponse>("/api/loans-given");

  const loans = data?.loans;

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingItem, setEditingItem] = useState<ApiLoanGiven | null>(null);

  const [formData, setFormData] = useState<LoanFormData>({
    borrowerName: "",
    amount: "",
    loanDate: localDateString(),
    expectedPaybackDate: "",
    interestRate: "",
    notes: "",
  });

  const resetForm = () => {
    setFormData({
      borrowerName: "",
      amount: "",
      loanDate: localDateString(),
      expectedPaybackDate: "",
      interestRate: "",
      notes: "",
    });
    setEditingItem(null);
  };

  const buildPayload = () => {
    const amount = Number.parseFloat(formData.amount);
    if (Number.isNaN(amount) || amount <= 0) return null;

    return {
      borrowerName: formData.borrowerName,
      amount,
      loanDate: formData.loanDate,
      expectedPaybackDate: formData.expectedPaybackDate || null,
      interestRate: formData.interestRate
        ? Number.parseFloat(formData.interestRate)
        : null,
      notes: formData.notes || null,
    };
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = buildPayload();
    if (!payload) {
      toast({ title: "Error", description: "Enter a valid amount", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      await apiFetch("/api/loans-given", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast({ title: "Success", description: "Loan added" });
      setIsAddOpen(false);
      resetForm();
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to add";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    const payload = buildPayload();
    if (!payload) {
      toast({ title: "Error", description: "Enter a valid amount", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/loans-given/${editingItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      toast({ title: "Success", description: "Loan updated" });
      setIsEditOpen(false);
      resetForm();
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to update";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: ApiLoanGiven) => {
    if (!confirm(`Delete loan to "${item.borrower_name}"? This will also remove all repayment history.`)) return;
    try {
      await apiFetch(`/api/loans-given/${item.id}`, { method: "DELETE" });
      toast({ title: "Success", description: "Loan deleted" });
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to delete";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const openEditDialog = (item: ApiLoanGiven) => {
    setEditingItem(item);
    setFormData({
      borrowerName: item.borrower_name,
      amount: item.amount.toString(),
      loanDate: item.loan_date,
      expectedPaybackDate: item.expected_payback_date ?? "",
      interestRate: item.interest_rate?.toString() ?? "",
      notes: item.notes ?? "",
    });
    setIsEditOpen(true);
  };

  const selectStatus = (status: LoanStatusFilter) => {
    const url = new URL(window.location.href);
    url.searchParams.set("status", status);
    window.history.replaceState(null, "", url);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || loans === undefined) {
    return (
      <Card>
        <CardContent className="py-8 text-center">
          <p className="text-sm text-muted-foreground">{error ?? "Failed to load loans given."}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={refresh}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const buckets = bucketLoans(loans);
  const visibleLoans = buckets[statusFilter];
  const emptyTitle = loans.length === 0
    ? "No loans given"
    : loanStatusFilters.find((filter) => filter.value === statusFilter)?.emptyTitle;
  const formFields = (
    <LoanFormFields
      formData={formData}
      onChange={(updates) => setFormData((prev) => ({ ...prev, ...updates }))}
    />
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Total lent"
          value={formatCurrency(data?.total_lent ?? 0)}
        />
        <StatTile
          label="Principal outstanding"
          value={formatCurrency(data?.total_outstanding ?? 0)}
          tone="text-obligation"
        />
        {/* Deliberately its own tile: unpaid interest is not counted in net
            worth, so folding it into the outstanding figure would inflate a
            number other pages read as money actually lent. */}
        <StatTile
          label="Interest outstanding"
          value={formatCurrency(data?.total_interest_outstanding ?? 0)}
          tone={(data?.total_interest_outstanding ?? 0) > 0 ? "text-obligation" : undefined}
        />
        <StatTile
          label="Active loans"
          value={String(data?.active_count ?? 0)}
        />
      </div>

      {/* Add button + dialogs */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogTrigger asChild>
          <Button className="w-full sm:w-auto">
            <Plus className="h-4 w-4 mr-2" />
            Add Loan
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add Loan Given</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAdd} className="space-y-4">
            {formFields}
            <div className="flex gap-2 pt-2">
              <Button type="submit" className="flex-1" disabled={saving}>
                {saving ? "Adding..." : "Add"}
              </Button>
              <Button type="button" variant="outline" onClick={() => setIsAddOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Loan</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleEdit} className="space-y-4">
            {formFields}
            <div className="flex gap-2 pt-2">
              <Button type="submit" className="flex-1" disabled={saving}>
                {saving ? "Saving..." : "Save Changes"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setIsEditOpen(false);
                  resetForm();
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <div role="group" aria-label="Loan status" className="flex flex-wrap gap-1.5">
        {loanStatusFilters.map((filter) => (
          <Button
            key={filter.value}
            type="button"
            size="sm"
            variant={statusFilter === filter.value ? "default" : "outline"}
            aria-pressed={statusFilter === filter.value}
            onClick={() => selectStatus(filter.value)}
          >
            {filter.label}
            <span className="tabular-nums opacity-75">{buckets[filter.value].length}</span>
          </Button>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {visibleLoans.length === 0 ? (
          <Card className="md:col-span-2">
            <CardContent className="pt-6 text-center text-muted-foreground">
              <p className="font-medium text-foreground">{emptyTitle}</p>
              {loans.length === 0 && (
                <p className="mt-1 text-sm">Track money you&apos;ve lent to others.</p>
              )}
            </CardContent>
          </Card>
        ) : (
          visibleLoans.map((item) => {
            const statusConfig = STATUS_CONFIG[item.status];
            const writtenOff = item.status === "defaulted"
              ? summariseWrittenOffLoan(item.interest)
              : null;
            const repaidPercent =
              item.amount > 0
                ? Math.min(
                    ((item.amount - item.outstanding_balance) / item.amount) * 100,
                    100,
                  )
                : 0;
            const overdue =
              !writtenOff &&
              item.status !== "fully_repaid" &&
              item.expected_payback_date != null &&
              item.expected_payback_date < localDateString();

            return (
              <Card
                key={item.id}
                className={item.status === "fully_repaid" ? "opacity-60" : ""}
              >
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className={`rounded-xl p-2 ${statusConfig.bg}`}>
                        <HandCoins className={`size-4 ${statusConfig.color}`} />
                      </div>
                      <div>
                        <CardTitle className="text-base">{item.borrower_name}</CardTitle>
                        <span
                          className={`inline-block text-xs font-medium px-2 py-0.5 rounded-full ${statusConfig.bg} ${statusConfig.color}`}
                        >
                          {statusConfig.label}
                        </span>
                      </div>
                    </div>
                    <div className="flex gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Edit loan to ${item.borrower_name}`}
                        onClick={() => openEditDialog(item)}
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        aria-label={`Delete loan to ${item.borrower_name}`}
                        onClick={() => handleDelete(item)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Amount Lent</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {formatCurrency(item.amount)}
                    </span>
                  </div>

                  {!writtenOff && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Outstanding</span>
                      <span className="font-semibold tabular-nums text-obligation">
                        {formatCurrency(item.outstanding_balance)}
                      </span>
                    </div>
                  )}

                  {/* Repayment progress bar */}
                  <div className="h-1.5 overflow-hidden rounded-full bg-track">
                    {/* Repayment progress is neutral ink once complete — money
                        coming back is not giving. Amber while outstanding, since
                        an unpaid loan is an obligation owed to you. */}
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        repaidPercent >= 100 ? "bg-foreground/70" : "bg-obligation"
                      }`}
                      style={{ width: `${repaidPercent}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {repaidPercent.toFixed(0)}% of principal repaid
                  </p>

                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground flex items-center gap-1.5">
                      <CalendarDays className="size-3.5" />
                      Loan Date
                    </span>
                    <span className="font-medium">
                      {formatCalendarDate(item.loan_date)}
                    </span>
                  </div>

                  {item.expected_payback_date && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground flex items-center gap-1.5">
                        <Clock className="size-3.5" />
                        Expected Payback
                      </span>
                      <span
                        className={`font-medium flex items-center gap-1 ${
                          overdue ? "text-expense" : ""
                        }`}
                      >
                        {overdue && <AlertTriangle className="size-3" />}
                        {formatCalendarDate(item.expected_payback_date)}
                        {overdue && (
                          <span className="text-xs ml-1">(overdue)</span>
                        )}
                      </span>
                    </div>
                  )}

                  {writtenOff && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm">
                        <span className="text-muted-foreground">Interest collected</span>
                        <span className="font-semibold tabular-nums">
                          {formatCurrency(writtenOff.interestCollected)}
                          {writtenOff.agreedInterest != null && (
                            <span className="font-normal text-muted-foreground">
                              {" "}of {formatCurrency(writtenOff.agreedInterest)} agreed
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">Written off</span>
                        <span className="font-semibold tabular-nums">
                          {formatCurrency(writtenOff.amountWrittenOff)}
                        </span>
                      </div>
                    </>
                  )}

                  {!writtenOff && item.interest.accrued_interest > 0 && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">
                        Interest {item.interest.settled_on ? "charged" : "accrued"}
                        {item.interest_rate != null && (
                          <span className="text-xs"> · {item.interest_rate}%/mo</span>
                        )}
                      </span>
                      <span className="font-semibold tabular-nums text-obligation">
                        {formatCurrency(item.interest.accrued_interest)}
                      </span>
                    </div>
                  )}

                  {!writtenOff && item.interest.payoff_today > 0 && item.interest.accrued_interest > 0 && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">To settle today</span>
                      <span className="font-semibold tabular-nums">
                        {formatCurrency(item.interest.payoff_today)}
                      </span>
                    </div>
                  )}

                  {/* An overrun is the figure worth surfacing without a click. */}
                  {!writtenOff && item.interest.expected_interest != null &&
                    item.interest.accrued_interest > item.interest.expected_interest && (
                      <p className="flex items-center gap-1.5 text-xs text-obligation">
                        <AlertTriangle className="size-3 flex-none" />
                        {formatCurrency(
                          Math.round(
                            (item.interest.accrued_interest -
                              item.interest.expected_interest) *
                              100,
                          ) / 100,
                        )}{" "}
                        over the {formatCurrency(item.interest.expected_interest)} assumed
                      </p>
                    )}

                  {!writtenOff && item.interest_rate != null && item.interest.accrued_interest === 0 && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Interest rate</span>
                      <span className="font-medium tabular-nums">
                        {item.interest_rate}% a month
                      </span>
                    </div>
                  )}

                  {item.notes && (
                    <p className="text-xs text-muted-foreground italic pt-1">
                      {item.notes}
                    </p>
                  )}

                  {/* Repayments and the interest schedule live on the detail
                      page now. Two places to record a repayment is one too
                      many, and the schedule cannot fit in a card. */}
                  <Link
                    href={`/dashboard/loans/${item.id}`}
                    className="mt-2 flex h-9 items-center justify-center gap-1.5 rounded-[9px] text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                  >
                    <History className="size-3" />
                    Repayments &amp; interest schedule
                    <ChevronRight className="size-3" />
                  </Link>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
