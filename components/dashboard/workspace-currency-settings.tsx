"use client";

import { useState } from "react";
import { Coins, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { useWorkspace } from "@/contexts/workspace-context";
import { apiFetch, useApiQuery } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { currencyChoices, currencyLabel } from "@/lib/currency";
import { formatCurrency } from "@/lib/utils";
import { VAT_KEEPS_POUNDS } from "@/lib/vat";
import type { ApiCurrencyStatus } from "@/types";

export function WorkspaceCurrencySettings() {
  const { activeWorkspace, refreshWorkspaces } = useWorkspace();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("");
  const [saving, setSaving] = useState(false);
  const isOwner = activeWorkspace?.role === "owner";
  const url = isOwner ? `/api/workspaces/${activeWorkspace.id}/currency` : null;
  const { data: status, refresh } = useApiQuery<ApiCurrencyStatus>(url);

  if (!activeWorkspace) return null;
  const current = activeWorkspace.currency;
  const mismatched = status?.mismatched ?? [];
  const vatOn = activeWorkspace.vat_start_date !== null;
  const possible = currencyChoices(current).filter(({ code }) =>
    code === current ? mismatched.length > 0 : !vatOn);
  const usedInPayments = possible.filter(({ code }) => code !== current && status?.usedInPayments.includes(code));
  const choices = possible.filter((item) => !usedInPayments.includes(item));

  const correct = async () => {
    if (!url || !choice) return;
    setSaving(true);
    try {
      await apiFetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currency: choice }),
      });
      toast({
        title: `Currency label is now ${choice}`,
        description: "No amounts were converted.",
      });
      setOpen(false);
      refresh();
      refreshWorkspaces();
    } catch (error) {
      toast({
        title: "Currency label not corrected",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="size-4 text-brand" />
          Currency
        </CardTitle>
        <CardDescription>
          Every amount in this workspace is in {currencyLabel(current)}. The currency is
          fixed once the workspace holds money records, because Sika does not convert amounts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {mismatched.length > 0 && (
          <p className="rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense">
            Some accounts or giving reserves are still labelled {mismatched.join(", ")}, because this
            workspace’s currency was changed after they were added. Correct the label so that they all match.
          </p>
        )}
        {isOwner ? (
          <Button type="button" variant="outline" onClick={() => { setChoice(""); setOpen(true); }}>
            Correct the currency label
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Only the workspace owner can correct it.</p>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(next) => { if (!saving) setOpen(next); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Correct the currency label</DialogTitle>
            <DialogDescription>
              Use this only if the wrong currency was chosen when this workspace was set up.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {vatOn && <p className="text-sm">{VAT_KEEPS_POUNDS}</p>}
            {choices.length > 0 && <div className="space-y-2">
              <Label htmlFor="corrected-currency">The amounts were always in</Label>
              <Select value={choice} onValueChange={setChoice}>
                <SelectTrigger id="corrected-currency">
                  <SelectValue placeholder="Select currency" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {item.code} · {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {usedInPayments.length > 0 && (
                <p className="text-[12.5px] text-muted-foreground">
                  Not offered: {usedInPayments.map((item) => item.code).join(", ")}, because payments here
                  were already sent or received in {usedInPayments.length === 1 ? "it" : "them"}.
                </p>
              )}
            </div>}
            {choices.length > 0 && <div className="space-y-2 rounded-xl border border-border/60 bg-muted/40 p-4 text-sm">
              <p className="font-semibold">No amounts are converted.</p>
              <p>
                {choice && choice !== current
                  ? `${formatCurrency(1000, current)} becomes ${formatCurrency(1000, choice)}. `
                  : ""}
                Only the label changes, on this workspace, all of its accounts and its giving reserves
                together. Past reports and exports will show the new currency too.
              </p>
            </div>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>
              {choices.length > 0 ? "Cancel" : "Close"}
            </Button>
            {choices.length > 0 && <Button type="button" disabled={!choice || saving} onClick={() => void correct()}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {choice ? `Change the label to ${choice}` : "Change the label"}
            </Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
