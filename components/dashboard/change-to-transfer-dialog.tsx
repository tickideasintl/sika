"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch, useApiQuery } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { openQuestions, type MatchOption } from "@/lib/import-matching";
import { formatCurrency } from "@/lib/utils";
import type { ApiFinancialAccount, ApiTransaction } from "@/types";
import { describeMatch, formatDay } from "./match-description";

export function ChangeToTransferDialog({ transaction, accounts, onClose, onChanged }: {
  transaction: ApiTransaction;
  accounts: ApiFinancialAccount[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [ownAccountId, setOwnAccountId] = useState(transaction.account_id ?? "");
  const [chosenAccountId, setChosenAccountId] = useState("");
  const [match, setMatch] = useState<string>();
  const [declined, setDeclined] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { data, loading, error: loadError } = useApiQuery<{ blocked: string | null; options: MatchOption[] }>(
    `/api/transactions/${transaction.id}/transfer${ownAccountId ? `?accountId=${encodeURIComponent(ownAccountId)}` : ""}`,
  );
  const incoming = transaction.type === "income";
  const options = data?.options ?? [];
  const suggested = [...openQuestions([{ lineNumber: 0, options }], {}).values()][0];
  const otherAccountId = chosenAccountId || suggested?.otherAccountId || "";
  const forAccount = options.filter((option) => option.otherAccountId === otherAccountId);
  const question = openQuestions([{ lineNumber: 0, options: forAccount }], { 0: { match, declined } }).get(0);
  const matched = forAccount.find(({ id }) => id === match);
  const other = accounts.find(({ id }) => id === otherAccountId);
  const blocked = data?.blocked ?? loadError;

  const reset = () => {
    setMatch(undefined);
    setDeclined([]);
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/transactions/${transaction.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otherAccountId, accountId: ownAccountId || null, match, declined }),
      });
      toast({ title: "Changed to a transfer", description: "You can see it under Accounts." });
      onChanged();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "It could not be changed");
    } finally {
      setSaving(false);
    }
  };

  const accountSelect = (id: string, label: string, value: string, exclude: string, onChange: (value: string) => void) => (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={(next) => { onChange(next); reset(); }}>
        <SelectTrigger id={id}><SelectValue placeholder="Choose an account" /></SelectTrigger>
        <SelectContent>
          {accounts.filter((account) => account.id !== exclude).map((account) => (
            <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change to a transfer</DialogTitle>
          <DialogDescription>
            {[transaction.payee || transaction.category, formatDay(transaction.date), `${formatCurrency(transaction.amount)} ${incoming ? "in" : "out"}`].join(" · ")}
          </DialogDescription>
        </DialogHeader>
        {loading && !data ? (
          <div className="flex justify-center py-8"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
        ) : blocked ? (
          <p role="alert" className="rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense">
            This cannot become a transfer. {blocked}
          </p>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              For money moved between your own accounts. It will no longer count as {incoming ? "income" : "spending"}.
            </p>
            {!transaction.account_id && accountSelect(
              "transfer-own", incoming ? "Account it arrived in" : "Account it left", ownAccountId, otherAccountId, setOwnAccountId,
            )}
            {accountSelect(
              "transfer-other", incoming ? "Account it came from" : "Account it went to", otherAccountId, ownAccountId, setChosenAccountId,
            )}
            {(question ?? matched) && (
              <div className="space-y-3 rounded-xl border border-obligation/30 bg-obligation-surface/60 p-4 text-sm">
                <p className="font-medium">
                  {(question ?? matched)!.kind === "side"
                    ? "Is this the other side of the transfer?"
                    : "Is this transfer already recorded?"}
                </p>
                <p className="break-words tabular-nums">{describeMatch((question ?? matched)!, transaction.amount)}</p>
                {question?.blocked && <p className="text-expense">This cannot be matched. {question.blocked}</p>}
                <div className="flex flex-col gap-2 sm:flex-row">
                  {!question?.blocked && (
                    <Button
                      type="button" className="h-10" variant={matched ? "default" : "outline"} aria-pressed={Boolean(matched)}
                      onClick={() => { if (question) setMatch(question.id); setError(null); }}
                    >
                      Yes, match them
                    </Button>
                  )}
                  <Button
                    type="button" variant="outline" className="h-10"
                    onClick={() => {
                      setDeclined((current) => [...current, (question ?? matched)!.id]);
                      setMatch(undefined);
                      setError(null);
                    }}
                  >
                    No, not related
                  </Button>
                </div>
              </div>
            )}
            {other?.account_class === "liability" && !incoming && (
              <p className="text-sm text-muted-foreground">
                What you buy with {other.name} is the spending, so those purchases need to be in Sika too.
              </p>
            )}
            {error && (
              <p role="alert" className="rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense">{error}</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>{blocked ? "Close" : "Cancel"}</Button>
          {!blocked && (
            <Button
              type="button" onClick={() => void save()}
              disabled={saving || !ownAccountId || !otherAccountId || Boolean(question)}
            >
              {saving ? "Changing..." : question ? "Answer the question first" : "Change to a transfer"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
