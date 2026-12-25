"use client";

import { type FormEvent, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { countsAs } from "@sika/core/refunds";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { RefundHint } from "@/components/dashboard/refund-hint";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, useApiQuery, useWorkspaceCurrency } from "@/hooks/use-api";
import { useRefundSuggestion } from "@/hooks/use-refund-suggestion";
import { useToast } from "@/hooks/use-toast";
import { formatCalendarDate } from "@/lib/civil-date";
import { REFUND_COPY } from "@/lib/refund-copy";
import { formatCurrency } from "@/lib/utils";
import type { ApiTransaction, TransactionType } from "@/types";

/** Changes only the mark and the category it needs, so it also works on reconciled payments, whose other details are locked. */
export function RefundDialog({ payment, onClose, onSaved }: {
  payment: ApiTransaction & { type: Exclude<TransactionType, "giving"> };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const currency = useWorkspaceCurrency();
  const categoryId = useId();
  const { data } = useApiQuery<{ categories: { id: string; name: string; type: TransactionType }[] }>("/api/categories");
  const [isRefund, setIsRefund] = useState(true);
  const [category, setCategory] = useState(payment.is_refund ? payment.category : "");
  const [saving, setSaving] = useState(false);
  const found = useRefundSuggestion(payment);
  const copy = REFUND_COPY[payment.type];
  const counts = countsAs({ type: payment.type, isRefund });
  const names = (data?.categories ?? []).filter(({ type }) => type === counts).map(({ name }) => name);
  if (category && !names.includes(category)) names.unshift(category);
  const name = payment.payee || payment.category;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await apiFetch(`/api/transactions/${payment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isRefund, category }),
      });
      toast({
        title: isRefund ? "Marked as a refund" : "No longer a refund",
        description: `${formatCurrency(payment.amount, currency)} now ${isRefund ? "lowers" : "counts as"} ${counts === "income" ? "income" : "spending"} in ${category}`,
      });
      onSaved();
      onClose();
    } catch (error) {
      toast({ title: "Not saved", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{payment.is_refund ? "Change refund" : "Mark as a refund"}</DialogTitle>
          <DialogDescription>
            {name} · {formatCalendarDate(payment.date)} · {payment.type === "income" ? "received" : "paid"}{" "}
            {formatCurrency(payment.amount, currency)}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          {payment.is_refund && (
            <ChoiceChips
              label="What it is"
              options={[
                { value: "refund", label: "A refund" },
                { value: "not", label: payment.type === "income" ? "Income" : "An expense" },
              ]}
              value={isRefund ? "refund" : "not"}
              onChange={(value) => {
                setIsRefund(value === "refund");
                setCategory(value === "refund" ? payment.category : "");
              }}
            />
          )}
          {isRefund && <p className="text-sm text-muted-foreground">{copy.effect}</p>}
          {isRefund && found?.suggestion && category !== found.suggestion.category && (
            <RefundHint suggestion={found.suggestion} onUse={setCategory} />
          )}
          <div className="space-y-2">
            <Label htmlFor={categoryId}>{isRefund ? copy.category : "Category"}</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger id={categoryId} className="h-11"><SelectValue placeholder="Select category" /></SelectTrigger>
              <SelectContent>
                {names.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            It counts in {formatCalendarDate(payment.date, { month: "long", year: "numeric" })}, when the money moved. Earlier months and your account balance stay as they are.
            {isRefund && !payment.is_refund && found && found.set_aside > 0 &&
              ` ${formatCurrency(found.set_aside, currency)} was set aside for giving from this, and goes back. Gifts you have recorded stay.`}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" className="h-11" disabled={saving || !category}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {isRefund ? "Save refund" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
