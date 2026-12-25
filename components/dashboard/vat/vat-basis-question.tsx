"use client";

import { useState } from "react";
import { send } from "@/components/dashboard/projects/form-dialog";
import { useVatSettingsOffered } from "@/components/dashboard/vat/vat-settings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useWorkspace } from "@/contexts/workspace-context";
import { useToast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/utils";
import type { VatBasis } from "@/types";

/** Asks once whether VAT counts by invoice or by payment. Shows nothing once the owner has said. */
export function VatBasisQuestion({ onChosen }: { onChosen: () => void }) {
  const { activeWorkspace, refreshWorkspaces } = useWorkspace();
  const canAnswer = useVatSettingsOffered();
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  if (!activeWorkspace?.vat_start_date || activeWorkspace.vat_basis) return null;

  const choose = async (basis: VatBasis) => {
    setSaving(true);
    try {
      await send(`/api/workspaces/${activeWorkspace.id}/vat`, "PATCH", { basis });
      toast(basis === "invoices"
        ? { title: "VAT counts by invoice date", description: "Nothing changes until you record an invoice." }
        : { title: "VAT counts when money moves", description: "You can change it in VAT settings." });
      refreshWorkspaces();
      onChosen();
    } catch (error) {
      toast({
        title: "Not saved",
        description: error instanceof Error ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle as="h2">How do you account for VAT?</CardTitle></CardHeader>
      <CardContent className="space-y-3.5">
        <p className="text-sm">
          Most businesses owe VAT from the date on the invoice, paid or not. On HMRC&apos;s Cash Accounting Scheme you
          owe it when the money moves.
        </p>
        {canAnswer ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={saving} onClick={() => void choose("invoices")}>By invoice date</Button>
              <Button type="button" variant="outline" disabled={saving} onClick={() => void choose("payments")}>
                When money moves
              </Button>
            </div>
            <div className="space-y-1.5 text-xs text-muted-foreground">
              <p>
                Not sure? Your accountant can tell you. No figure changes when you choose. Until you do, Sika counts VAT
                when the money moves, so it can show less than you owe.
              </p>
              <p>
                If you choose the invoice date, also record any invoice that was still unpaid on{" "}
                {formatDate(activeWorkspace.vat_start_date)}. Otherwise its VAT counts twice when it is paid.
              </p>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            The owner of this workspace has not said yet. Until then Sika counts VAT when the money moves, so it can
            show less than you owe.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
