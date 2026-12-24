"use client";

import { type FormEvent, useState } from "react";
import { Loader2 } from "lucide-react";
import { Segmented } from "@/components/dashboard/vat/segmented";
import { savePaymentVat } from "@/components/dashboard/vat/vat-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import { useToast } from "@/hooks/use-toast";
import { formatCalendarDate, localDateString } from "@/lib/civil-date";
import { formatCurrency } from "@/lib/utils";
import type { ApiFinancialAccount, ApiVatPayment, ApiVatPosition } from "@/types";

const NO_ACCOUNT = "__unassigned__";

const owes = (amount: number) =>
  `${amount < 0 ? "HMRC owes you" : "you owe"} ${formatCurrency(Math.abs(amount), "GBP")}`;

export function HmrcPaymentDialog({
  position,
  onClose,
  onSaved,
}: {
  position: ApiVatPosition;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: accountData } = useApiQuery<{ accounts: ApiFinancialAccount[] }>("/api/financial-accounts");
  const [type, setType] = useState<"expense" | "income">("expense");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(() => localDateString());
  const [accountId, setAccountId] = useState(NO_ACCOUNT);
  const [saving, setSaving] = useState(false);

  const value = Number(amount) || 0;
  const counted = date >= position.start_date;
  const after = position.owed + (type === "income" ? value : -value);
  // A bank import may already have brought this payment in.
  const lookup = useDebounce(
    value > 0 && date ? `/api/vat/possible-hmrc-payment?type=${type}&amount=${value}&date=${date}` : null,
    250,
  );
  const { data: found } = useApiQuery<{ payment: ApiVatPayment | null }>(lookup);
  const existing = found?.payment?.type === type && found.payment.amount === value ? found.payment : null;

  const save = async (work: () => Promise<unknown>) => {
    setSaving(true);
    try {
      await work();
      toast({ title: "HMRC payment saved" });
      onSaved();
      onClose();
    } catch (error) {
      toast({
        title: "HMRC payment not saved",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
      setSaving(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(() => apiFetch("/api/transactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        amount: value,
        date,
        accountId: accountId === NO_ACCOUNT ? null : accountId,
        category: "VAT",
        payee: "HMRC",
        vatSettlement: true,
      }),
    }));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>HMRC payment</DialogTitle>
          <DialogDescription>VAT you paid to HMRC, or VAT they paid back.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Segmented
            label="Direction"
            options={[
              { value: "expense", label: "Paid to HMRC" },
              { value: "income", label: "Received from HMRC" },
            ]}
            value={type}
            onChange={setType}
          />
          <div className="space-y-1.5">
            <Label htmlFor="hmrc-amount">Amount (£)</Label>
            <Input
              id="hmrc-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              autoFocus
              className="h-12 text-lg font-semibold tabular-nums"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          </div>
          {existing && (
            <div role="status" className="space-y-2 rounded-xl border border-border/60 bg-secondary/40 p-3 text-sm">
              <p>
                {formatCurrency(existing.amount, "GBP")} {type === "income" ? "from" : "to"}{" "}
                {existing.payee || existing.category} on {formatCalendarDate(existing.date)} is already in
                Transactions. If it is the same payment, adding it again would count it twice.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => void save(() => savePaymentVat(existing.id, { vatSettlement: true }))}
              >
                Use that one
              </Button>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hmrc-date">Date</Label>
              <Input
                id="hmrc-date"
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hmrc-account">Account (optional)</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger id="hmrc-account"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_ACCOUNT}>Unassigned</SelectItem>
                  {(accountData?.accounts ?? []).filter((account) => account.is_active).map((account) => (
                    <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div aria-live="polite" className="space-y-1 rounded-xl bg-secondary/50 p-3 text-sm">
            {counted ? (
              <p className="tabular-nums">
                Roughly: {owes(position.owed)}
                {value > 0 && <> → <b className="font-semibold">{owes(after)}</b></>}
              </p>
            ) : (
              <p>
                This is before {formatCalendarDate(position.start_date)}, when VAT starts counting, so it does not
                change what you owe.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Reports, budgets and giving leave this out, because it is not {type === "income" ? "income" : "spending"}.
            </p>
          </div>
          <DialogFooter className="-bottom-4 sm:-bottom-6">
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              Add HMRC payment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
