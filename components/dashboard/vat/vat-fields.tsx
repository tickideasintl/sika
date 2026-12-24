"use client";

import { useId } from "react";
import { STANDARD_VAT_BASIS_POINTS } from "@sika/core/vat";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { FigureStrip } from "@/components/dashboard/figure-strip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency } from "@/lib/utils";
import { draftVat, type VatChoice, type VatDraft } from "@/lib/vat";
import type { TransactionType } from "@/types";

export function VatFields({
  draft,
  onChange,
  amount,
  fee,
  type,
  allowHmrc = true,
  onProject = false,
}: {
  draft: VatDraft;
  onChange: (draft: VatDraft) => void;
  amount: string | number;
  fee?: string | number | null;
  type: TransactionType;
  /** False when the payment has a client or another currency, which an HMRC payment never has. */
  allowHmrc?: boolean;
  /** A project needs an answer now, because its profit depends on it. */
  onProject?: boolean;
}) {
  const id = useId();
  const incoming = type === "income";
  const options: { value: VatChoice; label: string }[] = [
    { value: "none", label: "No VAT" },
    { value: "standard", label: `${(draft.basisPoints ?? STANDARD_VAT_BASIS_POINTS) / 100}% included` },
    ...(!incoming || draft.choice === "all" ? [{ value: "all" as const, label: "All of it" }] : []),
    { value: "own", label: "Another amount" },
    ...((allowHmrc && !onProject) || draft.choice === "hmrc"
      ? [{ value: "hmrc" as const, label: incoming ? "Received from HMRC" : "Paid to HMRC" }]
      : []),
    ...(!onProject || draft.choice === "unchecked"
      ? [{ value: "unchecked" as const, label: "Not checked yet" }]
      : []),
  ];

  const total = Number(amount) || 0;
  const vat = draftVat(draft, { amount, fee });
  const inside = "error" in vat ? null : vat.vatAmount;
  const figures = draft.choice === "hmrc" || inside === null || total <= 0
    ? null
    : incoming
      ? [["Into your account", total], ["You keep", total - inside], ["VAT for HMRC", inside]] as const
      : [["Left your account", total], [onProject ? "Costs the project" : "Costs you", total - inside], ["You reclaim", inside]] as const;
  const error = draft.choice === "own" && draft.own !== "" && total > 0 && "error" in vat ? vat.error : null;

  return (
    <div className="space-y-2.5">
      <ChoiceChips
        label="VAT in this payment"
        options={options}
        value={draft.choice}
        onChange={(choice) => onChange({ ...draft, choice })}
      />

      {draft.choice === "own" && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-own`}>How much of it is VAT (£)</Label>
          <Input
            id={`${id}-own`}
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            placeholder="0.00"
            className="tabular-nums"
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-result`}
            value={draft.own}
            onChange={(event) => onChange({ ...draft, own: event.target.value })}
            required
          />
        </div>
      )}

      <div id={`${id}-result`} aria-live="polite" className="empty:hidden">
        {error ? (
          <p className="text-sm text-destructive">{error}.</p>
        ) : figures ? (
          <FigureStrip figures={figures.map(([label, value]) => [label, formatCurrency(value, "GBP")])} />
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        {draft.choice === "hmrc"
          ? `All of it is VAT. Reports, budgets and giving leave it out, because it is not ${incoming ? "income" : "spending"}.`
          : draft.choice === "unchecked"
            ? "Leave it here if you do not know. The VAT page lists it for you to check."
            : incoming
              ? "Use the VAT on your invoice."
              : "Only count VAT you can reclaim, and keep the VAT invoice or import VAT statement. VAT you cannot reclaim is part of the cost."}
      </p>
    </div>
  );
}
