"use client";

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn, formatCurrency } from "@/lib/utils";
import { draftVat, type VatChoice, type VatDraft } from "@/lib/vat";
import type { TransactionType } from "@/types";

export function VatFields({
  draft,
  onChange,
  amount,
  fee,
  type,
  allowHmrc = true,
}: {
  draft: VatDraft;
  onChange: (draft: VatDraft) => void;
  amount: string | number;
  fee?: string | number | null;
  type: TransactionType;
  /** False when the payment has a client or another currency, which an HMRC payment never has. */
  allowHmrc?: boolean;
}) {
  const id = useId();
  const incoming = type === "income";
  const options: { value: VatChoice; label: string }[] = [
    { value: "none", label: "No VAT" },
    { value: "standard", label: "20% included" },
    ...(!incoming || draft.choice === "all" ? [{ value: "all" as const, label: "All of it" }] : []),
    { value: "own", label: "Another amount" },
    ...(allowHmrc || draft.choice === "hmrc"
      ? [{ value: "hmrc" as const, label: incoming ? "Received from HMRC" : "Paid to HMRC" }]
      : []),
    { value: "unchecked", label: "Not checked yet" },
  ];

  const total = Number(amount) || 0;
  const vat = draftVat(draft, { amount, fee });
  const inside = "error" in vat ? null : vat.vatAmount;
  const figures = draft.choice === "hmrc" || inside === null || total <= 0
    ? null
    : incoming
      ? [["Into your account", total], ["You keep", total - inside], ["VAT for HMRC", inside]] as const
      : [["Left your account", total], ["Costs you", total - inside], ["You reclaim", inside]] as const;
  const error = draft.choice === "own" && draft.own !== "" && total > 0 && "error" in vat ? vat.error : null;

  return (
    <div className="space-y-2.5">
      <Label id={`${id}-label`}>VAT in this payment</Label>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const selected = draft.choice === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange({ ...draft, choice: option.value })}
              className={cn(
                "min-h-9 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected
                  ? "border-foreground/30 bg-secondary text-foreground"
                  : "border-border/80 bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>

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
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-secondary/50 p-3">
            {figures.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
                <dd className="text-sm font-semibold tabular-nums">{formatCurrency(value, "GBP")}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        {draft.choice === "hmrc"
          ? `All of it is VAT. Reports, budgets and giving still count it as ${incoming ? "income" : "spending"} for now.`
          : draft.choice === "unchecked"
            ? "Leave it here if you do not know. The VAT page lists it for you to check."
            : incoming
              ? "Use the VAT on your invoice."
              : "Only count VAT you can reclaim, and keep the VAT invoice or import VAT statement. VAT you cannot reclaim is part of the cost."}
      </p>
    </div>
  );
}
