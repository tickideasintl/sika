"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Plus,
  Edit2,
  Trash2,
  CalendarDays,
  Receipt,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Circle,
  Clock,
  Undo2,
  Users,
  SlidersHorizontal,
  CalendarOff,
  RotateCcw,
} from "lucide-react";
import { useApiQuery, apiFetch } from "@/hooks/use-api";
import type { ApiRecurringOutgoing } from "@/types";
import { useToast } from "@/hooks/use-toast";
import { formatCurrency } from "@/lib/utils";
import { lastMonthRange } from "@/lib/dashboard-period";
import {
  formatDaysUntilDue,
  getCurrentUtcDate,
  getDueState,
} from "@/lib/outgoings-date";
import { getOccurrenceDueDay, isScheduleEndedAsOf } from "@/lib/recurring-schedule";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatTile } from "@/components/dashboard/panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  EMPTY_REBILL,
  NO_CLIENT,
  RebillFields,
  type RebillFormData,
} from "@/components/dashboard/clients/rebill-fields";
import { RebillModeBadge } from "@/components/dashboard/clients/rebill-mode-badge";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { useVatStartDate } from "@/hooks/use-vat";
import { RECHARGE_VAT, rebillVatFields, savedRebillVat } from "@/lib/rebill";

const OUTGOING_CATEGORIES = [
  "Housing",
  "Utilities",
  "Insurance",
  "Phone & Internet",
  "Subscriptions",
  "Transport",
  "Childcare",
  "Memberships",
  "Other",
];

function getOrdinalSuffix(day: number) {
  if (day >= 11 && day <= 13) return "th";
  switch (day % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
}

function getCurrentMonthLabel() {
  return new Date().toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}

function formatShortDate(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

interface RecurringMoneyItem extends ApiRecurringOutgoing {
  occurrence: {
    id: string;
    state: "projected" | "recorded";
    status: "unsettled" | "partial" | "settled" | "overpaid";
    due_date?: string;
    expected_amount?: number;
    recorded_amount: number;
    outstanding_amount: number;
    overpaid_amount: number;
    settlements: Array<{
      transaction_id: string;
      provenance: "lifecycle-created" | "externally-created";
    }>;
  } | null;
}

interface OutgoingsResponse {
  items: RecurringMoneyItem[];
  monthly_total: number;
  /** The two halves of monthly_total, never netted against each other. */
  monthly_overhead: number;
  monthly_pass_through: number;
  active_count: number;
  period_month: string;
}

function itemIsPaid(item: RecurringMoneyItem) {
  return Boolean(
    item.occurrence &&
      item.occurrence.recorded_amount > 0 &&
      item.occurrence.outstanding_amount === 0,
  );
}

export function RecurringOutgoingsManagement() {
  const { toast } = useToast();
  const partyLabels = usePartyLabels();
  const vatOn = useVatStartDate() !== null;
  const {
    data,
    loading,
    error,
    refresh,
  } = useApiQuery<OutgoingsResponse>("/api/recurring-money?type=expense");

  const outgoings = data?.items;
  const monthlyTotal = data?.monthly_total ?? 0;
  const overhead = data?.monthly_overhead ?? 0;
  const passThrough = data?.monthly_pass_through ?? 0;

  // Share of income is the one figure this endpoint cannot answer on its own.
  const incomeRange = lastMonthRange();
  const { data: analytics } = useApiQuery<{ totalIncome: number }>(
    `/api/analytics?period=custom&startDate=${incomeRange.startDate}&endDate=${incomeRange.endDate}`
  );
  const monthlyIncome = analytics?.totalIncome;

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loggingPayment, setLoggingPayment] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<RecurringMoneyItem | null>(null);

  const [adjustingItem, setAdjustingItem] = useState<RecurringMoneyItem | null>(null);
  const [adjustScope, setAdjustScope] = useState<"this_month" | "ongoing">("this_month");
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustEffectiveFrom, setAdjustEffectiveFrom] = useState(getCurrentUtcDate());
  const [adjustNote, setAdjustNote] = useState("");
  const [savingAdjustment, setSavingAdjustment] = useState(false);

  const [endingItem, setEndingItem] = useState<RecurringMoneyItem | null>(null);
  const [endDateInput, setEndDateInput] = useState(getCurrentUtcDate());
  const [savingEnd, setSavingEnd] = useState(false);

  const [formData, setFormData] = useState({
    name: "",
    amount: "",
    dayOfMonth: "",
    category: "",
    startDate: "",
    endDate: "",
    notes: "",
    ...EMPTY_REBILL,
  });

  const resetForm = () => {
    setFormData({
      name: "",
      amount: "",
      dayOfMonth: "",
      category: "",
      startDate: "",
      endDate: "",
      notes: "",
      ...EMPTY_REBILL,
    });
    setEditingItem(null);
  };

  /** The rebill half of the form, in the shape the API takes. */
  const rebillPayload = (form: RebillFormData) => {
    const clientId = form.clientId === NO_CLIENT ? null : form.clientId;
    const rebillAmount = Number.parseFloat(form.rebillAmount);
    return {
      vendor: form.vendor.trim() || null,
      clientId,
      // A mode without a client cannot mean anything, so the pair is forced
      // consistent here as well as in the form and the CHECK constraint.
      rebillMode: clientId ? form.rebillMode : "none",
      rebillAmount:
        clientId && form.rebillMode === "fixed" && !Number.isNaN(rebillAmount)
          ? rebillAmount
          : null,
      ...(vatOn && rebillVatFields(clientId ? form.rebillMode : "none", form.rebillVat)),
    };
  };

  const handleLogPayment = async (item: RecurringMoneyItem) => {
    setLoggingPayment(item.id);
    try {
      if (!item.occurrence) throw new Error("Recurring money occurrence is unavailable");
      await apiFetch(
        `/api/recurring-money/occurrences/${encodeURIComponent(item.occurrence.id)}/settle`,
        { method: "POST" },
      );
      toast({
        title: "Payment recorded",
        description: `${item.name} marked as paid for ${getCurrentMonthLabel()}. This will count as an expense.`,
      });
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to log payment";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setLoggingPayment(null);
    }
  };

  const handleUndoPayment = async (item: RecurringMoneyItem) => {
    const transactionId = item.occurrence?.settlements.find(
      (settlement) => settlement.provenance === "lifecycle-created",
    )?.transaction_id;
    if (!itemIsPaid(item) || !item.occurrence || !transactionId) return;
    try {
      await apiFetch(
        `/api/recurring-money/occurrences/${encodeURIComponent(item.occurrence.id)}/settle?transactionId=${encodeURIComponent(transactionId)}`,
        { method: "DELETE" },
      );
      toast({
        title: "Payment undone",
        description: `${item.name} marked as unpaid for ${getCurrentMonthLabel()}.`,
      });
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to undo payment";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number.parseFloat(formData.amount);
    const dayOfMonth = Number.parseInt(formData.dayOfMonth, 10);

    if (Number.isNaN(amount) || amount <= 0) {
      toast({ title: "Error", description: "Enter a valid amount", variant: "destructive" });
      return;
    }
    if (Number.isNaN(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      toast({ title: "Error", description: "Day must be between 1 and 31", variant: "destructive" });
      return;
    }
    if (formData.startDate && formData.endDate && formData.startDate > formData.endDate) {
      toast({
        title: "Error",
        description: "End date must be on or after start date",
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    try {
      await apiFetch("/api/recurring-money", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name,
          amount,
          dayOfMonth,
          frequency: "monthly",
          category: formData.category || null,
          startDate: formData.startDate || null,
          endDate: formData.endDate || null,
          notes: formData.notes || null,
          type: "expense",
          ...rebillPayload(formData),
        }),
      });
      toast({ title: "Success", description: "Outgoing added" });
      setIsAddOpen(false);
      resetForm();
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to add outgoing";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;

    const amount = Number.parseFloat(formData.amount);
    const dayOfMonth = Number.parseInt(formData.dayOfMonth, 10);

    if (Number.isNaN(amount) || amount <= 0) {
      toast({ title: "Error", description: "Enter a valid amount", variant: "destructive" });
      return;
    }
    if (Number.isNaN(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      toast({ title: "Error", description: "Day must be between 1 and 31", variant: "destructive" });
      return;
    }
    if (formData.startDate && formData.endDate && formData.startDate > formData.endDate) {
      toast({
        title: "Error",
        description: "End date must be on or after start date",
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/recurring-money/${editingItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name,
          amount,
          dayOfMonth,
          frequency: "monthly",
          category: formData.category || null,
          startDate: formData.startDate || null,
          endDate: formData.endDate || null,
          notes: formData.notes || null,
          ...rebillPayload(formData),
          applyVatToPaid: vatOn && formData.applyVatToPaid,
        }),
      });
      toast({ title: "Success", description: "Outgoing updated" });
      setIsEditOpen(false);
      resetForm();
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to update outgoing";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: RecurringMoneyItem) => {
    if (!confirm(`Delete "${item.name}"?`)) return;
    try {
      await apiFetch(`/api/recurring-money/${item.id}`, { method: "DELETE" });
      toast({ title: "Success", description: "Outgoing deleted" });
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to delete outgoing";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const openEditDialog = (item: RecurringMoneyItem) => {
    setEditingItem(item);
    setFormData({
      name: item.name,
      amount: item.amount.toString(),
      dayOfMonth: item.day_of_month.toString(),
      category: item.category ?? "",
      startDate: item.start_date ?? "",
      endDate: item.end_date ?? "",
      notes: item.notes ?? "",
      vendor: item.payee ?? "",
      clientId: item.client_id ?? NO_CLIENT,
      rebillMode: item.rebill_mode,
      rebillAmount: item.rebill_amount?.toString() ?? "",
      rebillVat: item.client_id ? savedRebillVat(item) : RECHARGE_VAT,
      applyVatToPaid: false,
    });
    setIsEditOpen(true);
  };

  const openAdjustDialog = (item: RecurringMoneyItem) => {
    setAdjustingItem(item);
    setAdjustScope(item.occurrence ? "this_month" : "ongoing");
    setAdjustAmount(
      (item.occurrence?.expected_amount ?? item.amount).toString(),
    );
    setAdjustEffectiveFrom(getCurrentUtcDate());
    setAdjustNote("");
  };

  const handleSaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingItem) return;
    const amount = Number.parseFloat(adjustAmount);
    if (Number.isNaN(amount) || amount <= 0) {
      toast({ title: "Error", description: "Enter a valid amount", variant: "destructive" });
      return;
    }
    setSavingAdjustment(true);
    try {
      if (adjustScope === "this_month") {
        if (!adjustingItem.occurrence) {
          throw new Error("No occurrence available for this month");
        }
        await apiFetch(
          `/api/recurring-money/occurrences/${encodeURIComponent(adjustingItem.occurrence.id)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedAmount: amount }),
          },
        );
        toast({
          title: "Amount updated for this month",
          description: `${adjustingItem.name} set to ${formatCurrency(amount)} for ${getCurrentMonthLabel()}.`,
        });
      } else {
        if (!adjustEffectiveFrom) {
          toast({ title: "Error", description: "Select an effective date", variant: "destructive" });
          return;
        }
        await apiFetch(
          `/api/recurring-money/${encodeURIComponent(adjustingItem.id)}/amount-changes`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              amount,
              effectiveFrom: adjustEffectiveFrom,
              note: adjustNote.trim() || null,
            }),
          },
        );
        toast({
          title: "Amount change saved",
          description: `${adjustingItem.name} set to ${formatCurrency(amount)} from ${formatShortDate(adjustEffectiveFrom)}.`,
        });
      }
      setAdjustingItem(null);
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to adjust amount";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSavingAdjustment(false);
    }
  };

  const handleDeleteAmountChange = async (itemId: string, changeId: string) => {
    try {
      await apiFetch(
        `/api/recurring-money/${encodeURIComponent(itemId)}/amount-changes?changeId=${encodeURIComponent(changeId)}`,
        { method: "DELETE" },
      );
      toast({ title: "Amount change removed" });
      setAdjustingItem(null);
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to remove amount change";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const openEndDialog = (item: RecurringMoneyItem) => {
    setEndingItem(item);
    setEndDateInput(item.end_date ?? getCurrentUtcDate());
  };

  const handleConfirmEnd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!endingItem || !endDateInput) return;
    if (endingItem.start_date && endDateInput < endingItem.start_date) {
      toast({
        title: "Error",
        description: `End date must be on or after ${formatShortDate(endingItem.start_date)}`,
        variant: "destructive",
      });
      return;
    }
    const today = getCurrentUtcDate();
    const endsImmediately = endDateInput <= today;
    setSavingEnd(true);
    try {
      await apiFetch(`/api/recurring-money/${endingItem.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endDate: endDateInput,
          isActive: !endsImmediately,
        }),
      });
      toast({
        title: endsImmediately ? "Recurring payment ended" : "End date scheduled",
        description: endsImmediately
          ? `${endingItem.name} marked as ended on ${formatShortDate(endDateInput)}. Past history is preserved.`
          : `${endingItem.name} will end after ${formatShortDate(endDateInput)}.`,
      });
      setEndingItem(null);
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to end recurring payment";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSavingEnd(false);
    }
  };

  const handleResume = async (item: RecurringMoneyItem) => {
    try {
      await apiFetch(`/api/recurring-money/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: true, endDate: null }),
      });
      toast({
        title: "Recurring payment resumed",
        description: `${item.name} is active again.`,
      });
      refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to resume recurring payment";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || outgoings === undefined) {
    return (
      <Card>
        <CardContent className="py-8 text-center">
          <p className="text-sm text-muted-foreground">{error ?? "Failed to load outgoings."}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={refresh}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  // The month's schedule, split into active and ended/paused items.
  const today = getCurrentUtcDate();
  const activeOutgoings = outgoings
    .filter((o) => !isScheduleEndedAsOf({ isActive: o.is_active, endDate: o.end_date }, today))
    .sort((a, b) => a.day_of_month - b.day_of_month);
  const endedOutgoings = outgoings
    .filter((o) => isScheduleEndedAsOf({ isActive: o.is_active, endDate: o.end_date }, today))
    .sort((a, b) => (b.end_date ?? "").localeCompare(a.end_date ?? "") || a.name.localeCompare(b.name));
  const dueThisMonth = outgoings.filter((o) => o.occurrence !== null);
  const paidCount = dueThisMonth.filter((o) => itemIsPaid(o)).length;
  const overdueCount = dueThisMonth.filter(
    (o) =>
      !itemIsPaid(o) &&
      getDueState(getOccurrenceDueDay(o.day_of_month, o.occurrence?.due_date), false).urgency ===
        "overdue",
  ).length;
  const upcomingCount = dueThisMonth.length - paidCount - overdueCount;
  const unpaidTotal = dueThisMonth
    .filter((o) => !itemIsPaid(o))
    .reduce((sum, o) => sum + (o.occurrence?.outstanding_amount ?? o.amount), 0);
  // Share of income needs income, which this endpoint does not carry.
  const shareOfIncome =
    monthlyIncome && monthlyIncome > 0
      ? Math.round((monthlyTotal / monthlyIncome) * 100)
      : null;

  const formFields = (
    <>
      <div className="space-y-2">
        <Label htmlFor="outgoing-name">Name</Label>
        <Input
          id="outgoing-name"
          placeholder="e.g. Rent, Phone bill"
          value={formData.name}
          onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
          required
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="outgoing-amount">Amount</Label>
          <Input
            id="outgoing-amount"
            type="number"
            min="0.01"
            step="0.01"
            placeholder="0.00"
            value={formData.amount}
            onChange={(e) => setFormData((prev) => ({ ...prev, amount: e.target.value }))}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="outgoing-day">Day of Month</Label>
          <Input
            id="outgoing-day"
            type="number"
            min="1"
            max="31"
            placeholder="1-31"
            value={formData.dayOfMonth}
            onChange={(e) => setFormData((prev) => ({ ...prev, dayOfMonth: e.target.value }))}
            required
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="outgoing-category">Category</Label>
        <Select
          value={formData.category}
          onValueChange={(value) => setFormData((prev) => ({ ...prev, category: value }))}
        >
          <SelectTrigger id="outgoing-category" aria-label="Category">
            <SelectValue placeholder="Select..." />
          </SelectTrigger>
          <SelectContent>
            {OUTGOING_CATEGORIES.map((cat) => (
              <SelectItem key={cat} value={cat}>
                {cat}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <RebillFields
        value={formData}
        onChange={(updates) => setFormData((prev) => ({ ...prev, ...updates }))}
        paidVat={editingItem?.paid_vat}
      />

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="outgoing-start-date">Start date (optional)</Label>
          <Input
            id="outgoing-start-date"
            type="date"
            value={formData.startDate}
            onChange={(e) => setFormData((prev) => ({ ...prev, startDate: e.target.value }))}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="outgoing-end-date">End date (optional)</Label>
          <Input
            id="outgoing-end-date"
            type="date"
            value={formData.endDate}
            onChange={(e) => setFormData((prev) => ({ ...prev, endDate: e.target.value }))}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="outgoing-notes">Notes (optional)</Label>
        <Input
          id="outgoing-notes"
          placeholder="Any extra details..."
          value={formData.notes}
          onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
        />
      </div>
    </>
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile
          label="Committed each month"
          value={formatCurrency(monthlyTotal)}
          // The split is stated only when some of it is carried for someone;
          // an install that never uses clients sees the tile it always had.
          note={
            passThrough > 0
              ? `${formatCurrency(overhead)} yours · ${formatCurrency(passThrough)} carried`
              : undefined
          }
        />
        <StatTile
          label="Still unpaid"
          value={formatCurrency(unpaidTotal)}
          tone={unpaidTotal > 0 ? "text-obligation" : undefined}
        />
        <StatTile
          label="Share of income"
          value={shareOfIncome === null ? "—" : `${shareOfIncome}%`}
          note={passThrough > 0 ? "of last month's gross, before recovery" : "of last month's income"}
        />
      </div>

      {/* Add button + dialogs. The Clients link lives here because the sidebar
          is desktop-only and Clients has no slot in the five-item tab bar, so
          this is the one place a phone can reach it before any client exists. */}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
          <DialogTrigger asChild>
            <Button className="w-full sm:w-auto">
              <Plus className="h-4 w-4 mr-2" />
              Add Outgoing
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add Regular Outgoing</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleAdd} className="space-y-4">
              {formFields}
              <div className="flex gap-2 pt-2">
                <Button type="submit" className="flex-1" disabled={saving}>
                  {saving ? "Adding..." : "Add Outgoing"}
                </Button>
                <Button type="button" variant="outline" onClick={() => setIsAddOpen(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <Button variant="outline" asChild className="w-full sm:w-auto">
          <Link href="/dashboard/clients">
            <Users className="mr-2 size-4" />
            {partyLabels.plural}
          </Link>
        </Button>
      </div>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Outgoing</DialogTitle>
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

      <Dialog open={Boolean(adjustingItem)} onOpenChange={(open) => !open && setAdjustingItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Adjust amount — {adjustingItem?.name}</DialogTitle>
          </DialogHeader>
          {adjustingItem && (
            <form onSubmit={handleSaveAdjustment} className="space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant={adjustScope === "this_month" ? "default" : "outline"}
                  size="sm"
                  disabled={!adjustingItem.occurrence}
                  onClick={() => setAdjustScope("this_month")}
                >
                  This month only
                </Button>
                <Button
                  type="button"
                  variant={adjustScope === "ongoing" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setAdjustScope("ongoing")}
                >
                  From a date onward
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {adjustScope === "this_month"
                  ? `Changes only ${getCurrentMonthLabel()}. Future months stay at ${formatCurrency(adjustingItem.amount)}.`
                  : "Records an ongoing or scheduled future rate change without altering past settled payments."}
              </p>

              <div className={adjustScope === "ongoing" ? "grid grid-cols-2 gap-3" : "space-y-2"}>
                <div className="space-y-2">
                  <Label htmlFor="adjust-amount">New amount</Label>
                  <Input
                    id="adjust-amount"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={adjustAmount}
                    onChange={(e) => setAdjustAmount(e.target.value)}
                    required
                  />
                </div>
                {adjustScope === "ongoing" && (
                  <div className="space-y-2">
                    <Label htmlFor="adjust-effective-from">Effective from</Label>
                    <Input
                      id="adjust-effective-from"
                      type="date"
                      value={adjustEffectiveFrom}
                      onChange={(e) => setAdjustEffectiveFrom(e.target.value)}
                      required
                    />
                  </div>
                )}
              </div>

              {adjustScope === "ongoing" && (
                <div className="space-y-2">
                  <Label htmlFor="adjust-note">Note (optional)</Label>
                  <Input
                    id="adjust-note"
                    placeholder="e.g. Annual price increase, plan change"
                    value={adjustNote}
                    onChange={(e) => setAdjustNote(e.target.value)}
                  />
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <Button type="submit" className="flex-1" disabled={savingAdjustment}>
                  {savingAdjustment ? "Saving..." : "Save amount"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setAdjustingItem(null)}
                >
                  Cancel
                </Button>
              </div>

              {adjustingItem.amount_changes && adjustingItem.amount_changes.length > 0 && (
                <div className="border-t border-border/60 pt-3">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">Amount history</p>
                  <ul className="space-y-1.5 text-xs">
                    {adjustingItem.amount_changes.map((change) => (
                      <li
                        key={change.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-secondary/50 px-2.5 py-1.5"
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium tabular-nums">
                            {formatCurrency(change.amount)}
                          </span>
                          <span className="text-muted-foreground">
                            {" "}from {formatShortDate(change.effective_from)}
                          </span>
                          {change.effective_from > today && (
                            <span className="ml-1.5 rounded bg-obligation-surface px-1.5 py-0.5 text-[10.5px] font-medium text-obligation">
                              Scheduled
                            </span>
                          )}
                          {change.note && (
                            <span className="text-muted-foreground"> · {change.note}</span>
                          )}
                        </span>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-6 flex-none text-muted-foreground hover:text-destructive"
                          aria-label={`Remove amount change from ${change.effective_from}`}
                          onClick={() => handleDeleteAmountChange(adjustingItem.id, change.id)}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(endingItem)} onOpenChange={(open) => !open && setEndingItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>End recurring payment — {endingItem?.name}</DialogTitle>
          </DialogHeader>
          {endingItem && (
            <form onSubmit={handleConfirmEnd} className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Record when this recurring payment stops. Past payments and history stay intact.
              </p>
              <div className="space-y-2">
                <Label htmlFor="end-recurring-date">End date</Label>
                <Input
                  id="end-recurring-date"
                  type="date"
                  value={endDateInput}
                  onChange={(e) => setEndDateInput(e.target.value)}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  {endDateInput > today
                    ? `Stays active until ${formatShortDate(endDateInput)}, then stops automatically.`
                    : "Marks this payment as ended immediately and stops future projections."}
                </p>
              </div>
              <div className="flex gap-2 pt-1">
                <Button type="submit" className="flex-1" disabled={savingEnd}>
                  {savingEnd ? "Saving..." : endDateInput > today ? "Set end date" : "Mark as ended"}
                </Button>
                <Button type="button" variant="outline" onClick={() => setEndingItem(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* The month as a schedule, keyed by the day each bill falls due —
          one list read top to bottom, rather than a grid of equal cards. */}
      <div className="overflow-hidden rounded-[18px] border border-border/70 bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-[18px] pb-3.5 sm:px-6">
          <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
            {getCurrentMonthLabel()} schedule
          </h2>
          {dueThisMonth.length > 0 && (
            <span className="text-[12.5px] text-muted-foreground tabular-nums">
              {paidCount} paid · {overdueCount} overdue · {upcomingCount} upcoming
            </span>
          )}
        </div>

        {activeOutgoings.length === 0 ? (
          <div className="border-t border-border/60 px-5 py-12 text-center sm:px-6">
            <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-2xl bg-secondary">
              <CalendarDays className="size-5 text-muted-foreground" />
            </div>
            <p className="font-medium">No active outgoings</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Add your regular bills and payments to track them.
            </p>
          </div>
        ) : (
          <ul>
            {activeOutgoings.map((item) => {
              const isPaid = itemIsPaid(item);
              const displayAmount = item.occurrence?.expected_amount ?? item.amount;
              const isRevisedThisMonth =
                item.occurrence?.expected_amount !== undefined &&
                item.occurrence.expected_amount !== item.amount;
              const canUndo = Boolean(
                item.occurrence?.settlements.some(
                  (settlement) => settlement.provenance === "lifecycle-created",
                ),
              );
              const hasOccurrence = item.occurrence !== null;
              const effectiveDueDay = getOccurrenceDueDay(
                item.day_of_month,
                item.occurrence?.due_date,
              );
              const due = getDueState(effectiveDueDay, isPaid);
              const isOverdue = hasOccurrence && !isPaid && item.is_active && due.urgency === "overdue";
              const isToday = hasOccurrence && !isPaid && item.is_active && due.urgency === "today";
              const isLogging = loggingPayment === item.id;
              const StatusIcon = isPaid
                ? CheckCircle2
                : isOverdue
                ? AlertCircle
                : isToday
                ? Clock
                : CalendarDays;

              return (
                <li
                  key={item.id}
                  className={`flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-border/60 px-5 py-3.5 sm:px-6 ${
                    isOverdue
                      ? "bg-expense-surface/40"
                      : isToday
                      ? "bg-obligation-surface/40"
                      : ""
                  }`}
                >
                  <span
                    className={`w-9 flex-none text-center text-xs tabular-nums ${
                      isOverdue ? "text-expense" : "text-muted-foreground"
                    }`}
                  >
                    {item.day_of_month}
                    {getOrdinalSuffix(item.day_of_month)}
                  </span>

                  <StatusIcon
                    className={`size-4 flex-none ${
                      isOverdue
                        ? "text-expense"
                        : isToday
                        ? "text-obligation"
                        : "text-muted-foreground"
                    }`}
                  />

                  <span className="min-w-[7rem] flex-1">
                    <span
                      className={`block truncate text-[13.5px] font-medium ${
                        isPaid ? "text-muted-foreground line-through" : ""
                      }`}
                    >
                      {item.name}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
                      {item.category && <span>{item.category}</span>}
                      {item.frequency !== "monthly" && <span>· {item.frequency}</span>}
                      {item.start_date && item.start_date > today && (
                        <span>· Starts {formatShortDate(item.start_date)}</span>
                      )}
                      {item.end_date && (
                        <span>· Ends {formatShortDate(item.end_date)}</span>
                      )}
                      {item.next_amount_change && (
                        <span className="text-obligation">
                          · {formatCurrency(item.next_amount_change.amount)} from{" "}
                          {formatShortDate(item.next_amount_change.effective_from)}
                        </span>
                      )}
                      {item.client_name && (
                        <>
                          <span>· for {item.client_name}</span>
                          <RebillModeBadge mode={item.rebill_mode} vatMode={item.rebill_vat_mode} />
                        </>
                      )}
                    </span>
                  </span>

                  <span className="flex w-full flex-wrap items-center justify-end gap-x-3.5 gap-y-2 sm:w-auto sm:flex-nowrap">
                    <span className="flex-none">
                      {!hasOccurrence ? (
                        <span className="rounded-md bg-secondary px-2 py-[3px] text-[11.5px] text-muted-foreground">
                          Not due this month
                        </span>
                      ) : isPaid ? (
                        <span className="rounded-md bg-secondary px-2 py-[3px] text-[11.5px] text-muted-foreground">
                          Paid
                        </span>
                      ) : isOverdue ? (
                        <span className="rounded-md bg-expense-surface px-2 py-[3px] text-[11.5px] font-medium text-expense">
                          {formatDaysUntilDue(due.daysUntilDue)}
                        </span>
                      ) : (
                        <span
                          className={`text-[11.5px] ${
                            isToday ? "font-medium text-obligation" : "text-muted-foreground"
                          }`}
                        >
                          {formatDaysUntilDue(due.daysUntilDue)}
                        </span>
                      )}
                    </span>

                    <span className="flex-none text-right sm:w-[96px]">
                      <span
                        className={`block text-sm font-semibold tabular-nums ${
                          isPaid
                            ? "text-muted-foreground"
                            : isOverdue
                            ? "text-expense"
                            : "text-foreground"
                        }`}
                      >
                        {formatCurrency(displayAmount)}
                      </span>
                      {isRevisedThisMonth && (
                        <span className="block text-[10.5px] text-muted-foreground tabular-nums">
                          Usually {formatCurrency(item.amount)}
                        </span>
                      )}
                    </span>

                    <span className="flex flex-none items-center gap-1">
                      {hasOccurrence &&
                        (isPaid && canUndo ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2 text-xs text-muted-foreground"
                            onClick={() => handleUndoPayment(item)}
                          >
                            <Undo2 className="size-3" />
                            Undo
                          </Button>
                        ) : !isPaid ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 px-2.5 text-xs"
                            disabled={isLogging}
                            onClick={() => handleLogPayment(item)}
                          >
                            {isLogging ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Circle className="size-3" />
                            )}
                            Log paid
                          </Button>
                        ) : null)}
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Adjust amount for ${item.name}`}
                        title="Adjust amount"
                        onClick={() => openAdjustDialog(item)}
                      >
                        <SlidersHorizontal className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`End ${item.name}`}
                        title="End recurring payment"
                        onClick={() => openEndDialog(item)}
                      >
                        <CalendarOff className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Edit ${item.name}`}
                        onClick={() => openEditDialog(item)}
                      >
                        <Edit2 className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8 text-destructive hover:text-destructive"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => handleDelete(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {endedOutgoings.length > 0 && (
        <div className="overflow-hidden rounded-[18px] border border-border/70 bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-[16px] pb-3 sm:px-6">
            <h2 className="font-display text-sm font-semibold tracking-[-0.01em] text-muted-foreground">
              Ended &amp; paused ({endedOutgoings.length})
            </h2>
          </div>
          <ul>
            {endedOutgoings.map((item) => {
              const hasOccurrence = item.occurrence !== null;
              const isPaid = itemIsPaid(item);
              const canUndo = Boolean(
                item.occurrence?.settlements.some(
                  (settlement) => settlement.provenance === "lifecycle-created",
                ),
              );
              const isLogging = loggingPayment === item.id;
              const displayAmount = item.occurrence?.expected_amount ?? item.amount;

              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-border/60 px-5 py-3 opacity-75 sm:px-6"
                >
                  <span className="w-9 flex-none text-center text-xs text-muted-foreground tabular-nums">
                    {item.day_of_month}
                    {getOrdinalSuffix(item.day_of_month)}
                  </span>

                  <CalendarOff className="size-4 flex-none text-muted-foreground" />

                  <span className="min-w-[7rem] flex-1">
                    <span className="block truncate text-[13.5px] font-medium text-muted-foreground">
                      {item.name}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
                      <span>
                        {item.end_date
                          ? `Ended ${formatShortDate(item.end_date)}`
                          : "Paused"}
                      </span>
                      {item.category && <span>· {item.category}</span>}
                      {hasOccurrence && !isPaid && (
                        <span className="text-obligation">· Final bill unpaid</span>
                      )}
                    </span>
                  </span>

                  <span className="flex w-full flex-wrap items-center justify-end gap-x-3 gap-y-2 sm:w-auto sm:flex-nowrap">
                    <span className="flex-none text-right text-sm font-semibold text-muted-foreground tabular-nums sm:w-[96px]">
                      {formatCurrency(displayAmount)}
                    </span>

                    <span className="flex flex-none items-center gap-1">
                      {hasOccurrence &&
                        (isPaid && canUndo ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2 text-xs text-muted-foreground"
                            onClick={() => handleUndoPayment(item)}
                          >
                            <Undo2 className="size-3" />
                            Undo
                          </Button>
                        ) : !isPaid ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 px-2.5 text-xs"
                            disabled={isLogging}
                            onClick={() => handleLogPayment(item)}
                          >
                            {isLogging ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Circle className="size-3" />
                            )}
                            Log paid
                          </Button>
                        ) : null)}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => handleResume(item)}
                      >
                        <RotateCcw className="mr-1 size-3" />
                        Resume
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8"
                        aria-label={`Edit ${item.name}`}
                        onClick={() => openEditDialog(item)}
                      >
                        <Edit2 className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8 text-destructive hover:text-destructive"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => handleDelete(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
