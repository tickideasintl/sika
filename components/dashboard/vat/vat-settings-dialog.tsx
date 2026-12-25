"use client";

import { type FormEvent, useState } from "react";
import { Loader2 } from "lucide-react";
import { type VatQuarterEnds, vatQuarterEndsFrom } from "@sika/core/invoices";
import { Segmented } from "@/components/dashboard/vat/segmented";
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
import { useWorkspace, type Workspace } from "@/contexts/workspace-context";
import { apiFetch } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { localDateString } from "@/lib/civil-date";
import { calendarQuarterStart } from "@/lib/vat";
import type { VatBasis } from "@/types";

const QUARTER_ENDS: { value: VatQuarterEnds; label: string }[] = [
  { value: 0, label: "March, June, September, December" },
  { value: 1, label: "January, April, July, October" },
  { value: 2, label: "February, May, August, November" },
];

export function saveVatSettings(
  workspaceId: string,
  settings: {
    startDate: string | null;
    openingBalance?: number;
    basis?: VatBasis | null;
    quarterEnds?: VatQuarterEnds | null;
  },
) {
  return apiFetch(`/api/workspaces/${workspaceId}/vat`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
}

export function VatSettingsDialog({
  workspace,
  onClose,
  onSaved,
}: {
  workspace: Workspace;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { refreshWorkspaces } = useWorkspace();
  const { toast } = useToast();
  const isOn = workspace.vat_start_date !== null;
  const [scheme, setScheme] = useState<"standard" | "flat">("standard");
  const [startDate, setStartDate] = useState(
    () => workspace.vat_start_date ?? calendarQuarterStart(localDateString()),
  );
  const [owedBy, setOwedBy] = useState<"me" | "hmrc">(workspace.vat_opening_balance < 0 ? "hmrc" : "me");
  const [opening, setOpening] = useState(() => (isOn ? Math.abs(workspace.vat_opening_balance).toFixed(2) : ""));
  const [basis, setBasis] = useState(workspace.vat_basis);
  /** Follows the start date until someone chooses. */
  const [chosenEnds, setChosenEnds] = useState(workspace.vat_quarter_ends);
  const quarterEnds = chosenEnds ?? (startDate ? vatQuarterEndsFrom(startDate) : 0);
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const amount = Number(opening) || 0;
      await saveVatSettings(workspace.id, {
        startDate,
        openingBalance: owedBy === "hmrc" && amount > 0 ? -amount : amount,
        basis,
        quarterEnds: chosenEnds,
      });
      toast({ title: isOn ? "VAT settings saved" : "VAT is on" });
      refreshWorkspaces();
      onSaved?.();
      onClose();
    } catch (error) {
      toast({
        title: "VAT settings not saved",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isOn ? "VAT settings" : "Turn on VAT"}</DialogTitle>
          <DialogDescription>{workspace.name}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <Segmented
            label="Your VAT scheme"
            options={[{ value: "standard", label: "Standard" }, { value: "flat", label: "Flat Rate" }]}
            value={scheme}
            onChange={setScheme}
          />
          {scheme === "flat" ? (
            <div role="status" className="space-y-2 rounded-xl border border-border/60 bg-secondary/40 p-4 text-sm">
              <p className="font-semibold">Sika does not cover the Flat Rate Scheme yet.</p>
              <p>
                You pay HMRC a set share of your sales and usually cannot reclaim VAT on what you buy, so these
                figures would be wrong. Leave VAT off, enter the full amounts, and ask your accountant what to
                set aside.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Segmented<VatBasis | "">
                  label="VAT counts"
                  options={[
                    { value: "invoices", label: "By invoice date" },
                    { value: "payments", label: "When money moves" },
                  ]}
                  value={basis ?? ""}
                  onChange={(next) => setBasis(next || null)}
                />
                <p className="text-xs text-muted-foreground">
                  Choose &ldquo;When money moves&rdquo; only if you use HMRC&apos;s Cash Accounting Scheme.
                  {basis === null && " Until you choose, Sika counts it when money moves."}
                </p>
              </div>
              {isOn && workspace.vat_basis !== null && basis !== workspace.vat_basis && (
                <p role="status" className="rounded-xl border border-border/60 bg-secondary/40 p-3.5 text-[13px]">
                  <b className="font-semibold">If you have just moved between the two with HMRC,</b> use the first day of
                  the new way as the date below, and what you owed on that day as the amount. Otherwise Sika recounts
                  everything since the date. {basis === "payments" && "Your invoices are kept, but hidden."}
                </p>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="vat-start-date">Count VAT from</Label>
                <Input
                  id="vat-start-date"
                  type="date"
                  aria-describedby="vat-start-hint"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  required
                />
                <p id="vat-start-hint" className="text-xs text-muted-foreground">
                  Use the first day of your current VAT quarter.{" "}
                  {!isOn && "We have suggested the start of this calendar quarter, but yours may start in another month. "}
                  Your last VAT return shows the dates.
                </p>
              </div>
              <Segmented
                label="On that day, for earlier quarters"
                options={[{ value: "me", label: "I owed HMRC" }, { value: "hmrc", label: "HMRC owed me" }]}
                value={owedBy}
                onChange={setOwedBy}
              />
              <div className="space-y-1.5">
                <Label htmlFor="vat-opening">How much (£)</Label>
                <Input
                  id="vat-opening"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  className="tabular-nums"
                  value={opening}
                  onChange={(event) => setOpening(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Leave it at zero if everything was settled.
                  {basis === "invoices" &&
                    " Include the VAT on invoices dated before that day, paid or not, and record any that were still unpaid."}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vat-quarter-ends">Your VAT quarters end in</Label>
                <Select
                  value={String(quarterEnds)}
                  onValueChange={(value) => setChosenEnds(Number(value) as VatQuarterEnds)}
                >
                  <SelectTrigger id="vat-quarter-ends"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {QUARTER_ENDS.map(({ value, label }) => (
                      <SelectItem key={value} value={String(value)}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 rounded-xl border border-border/60 bg-secondary/40 p-4 text-sm">
                <p className="font-semibold">Your other figures leave VAT out</p>
                <p>
                  Reports, budgets, safe to spend and tithing use each payment without the VAT recorded in it, and
                  payments to and from HMRC count as nothing. A payment you have not checked counts in full. That
                  includes payments from before the date above, until you add their VAT in Transactions. Account
                  balances and amounts still to pay keep the VAT in. Net worth takes off the VAT you owe, so do not
                  record your VAT bill as a debt as well.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                The VAT page is a guide, not a VAT return, and Sika does not file anything. It counts only the invoices
                and payments you record, so work out your return from the invoices themselves. Sika does not cover partly
                exempt sales, second-hand margin schemes or sales taxed in another country.
                {!isOn && " Once a payment, a project price, a client's bill or an invoice uses VAT, it cannot be turned off."}
              </p>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={saving || scheme === "flat"}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {isOn ? "Save" : "Turn on VAT"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
