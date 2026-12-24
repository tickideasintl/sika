"use client";

import { type FormEvent, useState } from "react";
import { Loader2 } from "lucide-react";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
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
import type { ApiUncheckedPayment, ApiVatPayment } from "@/types";

export function savePaymentVat(id: string, vat: { vatAmount?: number | null; vatSettlement: boolean }) {
  return apiFetch(`/api/transactions/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(vat),
  });
}

/** VAT chosen for the part of a payment on no invoice, with what its invoices already hold added on. */
export function withInvoicedVat<Vat extends { vatAmount: number | null }>(vat: Vat, { invoiced_vat }: { invoiced_vat: number }): Vat {
  return vat.vatAmount === null
    ? vat
    : { ...vat, vatAmount: fromMinorUnits(toMinorUnits(vat.vatAmount) + toMinorUnits(invoiced_vat)) };
}

/** Changes only the VAT, so it also works on reconciled payments, whose other details are locked. */
export function VatDialog({
  payment,
  invoiced,
  onClose,
  onSaved,
}: {
  payment: ApiVatPayment;
  /** What invoices cover of an unchecked payment, so only the rest is asked about. */
  invoiced?: Pick<ApiUncheckedPayment, "invoiced_amount" | "invoiced_vat">;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState(() => savedVatDraft(payment));
  const [saving, setSaving] = useState(false);
  const name = payment.payee || payment.category;
  const partly = invoiced && invoiced.invoiced_amount > 0;
  const amount = partly
    ? fromMinorUnits(toMinorUnits(payment.amount) - toMinorUnits(invoiced.invoiced_amount))
    : payment.amount;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const vat = draftVat(draft, { amount, fee: payment.fee_amount });
    if ("error" in vat) {
      toast({ title: "Check the VAT", description: vat.error, variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await savePaymentVat(payment.id, partly ? withInvoicedVat(vat, invoiced) : vat);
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
            {partly && ` · only the ${formatCurrency(amount, "GBP")} on no invoice`}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <VatFields
            draft={draft}
            onChange={setDraft}
            amount={amount}
            fee={payment.fee_amount}
            type={payment.type}
            allowHmrc={!partly && !payment.client_id && !payment.project_id && !payment.original_currency}
          />
          <DialogFooter>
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
