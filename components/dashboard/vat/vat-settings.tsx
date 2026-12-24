"use client";

import { useState } from "react";
import Link from "next/link";
import { Percent } from "lucide-react";
import { saveVatSettings, VatSettingsDialog } from "@/components/dashboard/vat/vat-settings-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { formatDate, formatCurrency } from "@/lib/utils";
import { canUseVat } from "@/lib/vat";
import type { ApiVatPosition } from "@/types";

/** The VAT part of Settings, shown only to the owner of a business kept in pounds. */
export function useVatSettingsOffered() {
  const { activeWorkspace } = useWorkspace();
  return activeWorkspace?.role === "owner" && canUseVat(activeWorkspace);
}

export function VatSettings() {
  const { activeWorkspace, refreshWorkspaces } = useWorkspace();
  const { toast } = useToast();
  const offered = useVatSettingsOffered();
  const startDate = activeWorkspace?.vat_start_date ?? null;
  const { data } = useApiQuery<{ vat: ApiVatPosition | null }>(offered && startDate ? "/api/vat" : null);
  const [editing, setEditing] = useState(false);
  const [turningOff, setTurningOff] = useState(false);

  if (!offered || !activeWorkspace) return null;
  const opening = activeWorkspace.vat_opening_balance;

  const turnOff = async () => {
    try {
      await saveVatSettings(activeWorkspace.id, { startDate: null });
      toast({ title: "VAT is off" });
      refreshWorkspaces();
    } catch (error) {
      toast({
        title: "VAT is still on",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    }
  };

  return (
    <section id="vat" tabIndex={-1} className="scroll-mt-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Percent className="size-4 text-brand" />
            VAT
          </CardTitle>
          <CardDescription>
            {startDate
              ? `Counted from ${formatDate(startDate)}. On that day ${
                  opening === 0
                    ? "nothing was owed for earlier quarters"
                    : `${opening < 0 ? "HMRC owed you" : "you owed HMRC"} ${formatCurrency(Math.abs(opening), "GBP")}`
                }.${activeWorkspace.vat_basis
                  ? ` VAT counts ${activeWorkspace.vat_basis === "invoices" ? "by invoice date" : "when money moves"}.`
                  : ""}`
              : "For a VAT-registered business on the standard scheme. Record the VAT in each payment and see roughly what to set aside."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {startDate && (
            <p className="text-sm text-muted-foreground">
              Reports, budgets, safe to spend and tithing leave out the VAT you have recorded.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setEditing(true)}>
              {startDate ? "VAT settings" : "Turn on VAT"}
            </Button>
            {startDate && (
              <Button asChild variant="outline"><Link href="/dashboard/vat">Open the VAT page</Link></Button>
            )}
            {startDate && data?.vat?.can_turn_off && (
              <Button type="button" variant="ghost" onClick={() => setTurningOff(true)}>Turn off VAT</Button>
            )}
          </div>
          {startDate && data?.vat && !data.vat.can_turn_off && (
            <p className="text-xs text-muted-foreground">
              VAT cannot be turned off now that payments, project prices, bills to clients or invoices use it, because past figures would
              change without warning.
            </p>
          )}
        </CardContent>
      </Card>
      {editing && <VatSettingsDialog workspace={activeWorkspace} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={turningOff}
        onOpenChange={setTurningOff}
        title="Turn off VAT?"
        description="The VAT page and the VAT choices on payments will be hidden, and the opening amount will be cleared."
        confirmText="Turn off VAT"
        onConfirm={() => void turnOff()}
      />
    </section>
  );
}
