"use client";

import { useId } from "react";
import { toMinorUnits } from "@sika/core/money";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { FigureStrip } from "@/components/dashboard/figure-strip";
import { TextField } from "@/components/dashboard/projects/form-dialog";
import { Segmented } from "@/components/dashboard/vat/segmented";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspaceCurrency } from "@/hooks/use-api";
import { useVatStartDate } from "@/hooks/use-vat";
import { currencySymbol } from "@/lib/foreign-payment";
import type { DraftErrors, PriceDraft } from "@/lib/project-drafts";
import { splitPrice, unitPence } from "@/lib/project-profit";
import { currencyWord, projectMoney } from "@/lib/project-text";
import type { ProjectVatMode } from "@/types";

export const useVatOn = () => useVatStartDate() !== null;
export const useProjectMoney = () => projectMoney(useWorkspaceCurrency());

const VAT_MODES: { value: ProjectVatMode; label: string }[] = [
  { value: "plus", label: "Plus VAT" },
  { value: "included", label: "Including VAT" },
  { value: "none", label: "No VAT" },
];

/** A price in the workspace currency, how it was quoted, and what that comes to. */
export function PriceFields({
  label,
  question,
  draft,
  onChange,
  figures: [grossLabel, netLabel, vatLabel],
  errors,
  field,
  hint,
  partVat,
  large,
}: {
  label: string;
  question: string;
  draft: PriceDraft;
  onChange: (draft: PriceDraft) => void;
  /** What to call the bank amount, the part without VAT, and the VAT. */
  figures: [string, string, string];
  errors: DraftErrors;
  field: string;
  hint?: string;
  /** Offers a bill that is part VAT, in these words. */
  partVat?: string;
  large?: boolean;
}) {
  const vatOn = useVatOn();
  const money = useProjectMoney();
  const rateId = useId();
  const amount = Number(draft.amount);
  const part = draft.vatMode === "amount";
  const valid = amount > 0 && amount < 100_000_000 && (!part || Number(draft.vatAmount) <= amount);
  const split = valid
    ? splitPrice(unitPence(amount), {
        vat_mode: draft.vatMode,
        vat_rate_basis_points: Math.round(Number(draft.vatRate) * 100),
        planned_vat_amount: toMinorUnits(Math.max(0, Number(draft.vatAmount)).toFixed(2)) / 100,
      })
    : null;
  return (
    <div className="space-y-3">
      <TextField
        label={`${label} (${currencySymbol(money.currency)})`}
        type="money"
        large={large}
        value={draft.amount}
        onChange={(value) => onChange({ ...draft, amount: value })}
        error={errors[field]}
      />
      {vatOn && (
        <>
          <ChoiceChips
            label={question}
            options={partVat ? [...VAT_MODES, { value: "amount", label: partVat }] : VAT_MODES}
            value={draft.vatMode}
            onChange={(vatMode) => onChange({ ...draft, vatMode })}
          />
          {part && (
            <TextField
              label="How much of it is VAT (£)"
              type="money"
              value={draft.vatAmount}
              onChange={(value) => onChange({ ...draft, vatAmount: value })}
              error={errors.vatAmount}
            />
          )}
          <div aria-live="polite" className="empty:hidden">
            {split && (
              <FigureStrip
                figures={[
                  [grossLabel, money.plain(split.gross)],
                  [netLabel, money.plain(split.net)],
                  [vatLabel, money.plain(split.vat)],
                ]}
              />
            )}
          </div>
          {(draft.vatMode === "plus" || draft.vatMode === "included") && (
            <div className="flex items-center gap-2">
              <Label htmlFor={rateId}>VAT rate</Label>
              <Select value={draft.vatRate} onValueChange={(vatRate) => onChange({ ...draft, vatRate })}>
                <SelectTrigger id={rateId} className="h-9 w-24"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[...new Set(["20", "5", "0", draft.vatRate])].map((rate) => (
                    <SelectItem key={rate} value={rate}>{rate}%</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </>
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** The currency to offer beside the workspace's own. */
const otherCurrency = (home: string, chosen: string | null) => chosen ?? (home === "USD" ? "EUR" : "USD");

export function CurrencyChoice({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (currency: string | null) => void;
}) {
  const home = useWorkspaceCurrency();
  const other = otherCurrency(home, value);
  return (
    <Segmented
      label={label}
      options={[{ value: home, label: currencyWord(home) }, { value: other, label: currencyWord(other) }]}
      value={value ?? home}
      onChange={(currency) => onChange(currency === home ? null : currency)}
    />
  );
}

/** What a supplier charges, in either currency. VAT is only asked about in the workspace's own. */
export function SupplierPriceFields({
  currencyLabel,
  amountLabel,
  foreignAmountLabel = amountLabel,
  foreignHint,
  onChange,
  ...price
}: Omit<Parameters<typeof PriceFields>[0], "label"> & {
  currencyLabel: string;
  amountLabel: string;
  foreignAmountLabel?: string;
  foreignHint?: string;
}) {
  const home = useWorkspaceCurrency();
  const { draft, errors, field } = price;
  return (
    <>
      <CurrencyChoice
        label={currencyLabel}
        value={draft.currency}
        onChange={(currency) => onChange({ ...draft, currency })}
      />
      {draft.currency ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 items-start gap-3">
            <TextField
              label={`${foreignAmountLabel} (${currencySymbol(draft.currency)})`}
              type="money"
              value={draft.amount}
              onChange={(amount) => onChange({ ...draft, amount })}
              error={errors[field]}
            />
            <TextField
              label={`${currencyWord(draft.currency)} to ${currencySymbol(home)}1 you expect`}
              type="money"
              value={draft.rate}
              onChange={(rate) => onChange({ ...draft, rate })}
              error={errors[`${field}Rate`]}
            />
          </div>
          {foreignHint && <p className="text-xs text-muted-foreground">{foreignHint}</p>}
        </div>
      ) : (
        <PriceFields {...price} label={amountLabel} onChange={onChange} />
      )}
    </>
  );
}
