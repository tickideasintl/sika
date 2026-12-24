"use client";

import { type FormEvent, useState } from "react";
import { Loader2 } from "lucide-react";
import { VatFields } from "@/components/dashboard/vat/vat-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiFetch } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { formatCalendarDate } from "@/lib/civil-date";
import { formatCurrency } from "@/lib/utils";
import { draftVat, savedVatDraft } from "@/lib/vat";
import type { ApiVatPayment } from "@/types";

export function savePaymentVat(id: string, vat: { vatAmount?: number | null; vatSettlement: boolean }) {
  return apiFetch(`/api/transactions/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(vat),
  });
}

/** Changes only the VAT, so it also works on reconciled payments, whose other details are locked. */
export function VatDialog({
  payment,
  onClose,
  onSaved,
}: {
  payment: ApiVatPayment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(() => savedVatDraft(payment));
  const [saving, setSaving] = useState(false);
  const name = payment.payee || payment.category;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const vat = draftVat(draft, { amount: payment.amount, fee: payment.fee_amount });
    if ("error" in vat) {
      toast({ title: "Check the VAT", description: vat.error, variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await savePaymentVat(payment.id, vat);
      toast({ title: "VAT saved", description: name });
      onSaved();
      onClose();
    } catch (error) {
      toast({
        title: "VAT not saved",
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
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            {formatCalendarDate(payment.date)} · {payment.type === "income" ? "received" : "paid"}{" "}
            {formatCurrency(payment.amount, "GBP")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <VatFields
            draft={draft}
            onChange={setDraft}
            amount={payment.amount}
            fee={payment.fee_amount}
            type={payment.type}
            allowHmrc={!payment.client_id && !payment.project_id && !payment.original_currency}
          />
          <DialogFooter className="-bottom-4 sm:-bottom-6">
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              Save VAT
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
