"use client";

import { type RefObject, useMemo } from "react";
import {
  exchangeRate,
  homeAmountFromRate,
  ORIGINAL_CURRENCIES,
  originalCurrencyDecimals,
} from "@sika/core/foreign-payment";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currencySymbol, formatExchangeRate } from "@/lib/foreign-payment";
import { formatCurrency } from "@/lib/utils";
import type { TransactionType } from "@/types";

export interface ForeignPaymentDraft {
  /** Empty until chosen, which means the first currency on offer. */
  currency: string;
  amount: string;
  fee: string;
  /** Set when only the rate is known, so the home amount is worked out from it. */
  rate: { value: string; base: "home" | "original" } | null;
}

export const EMPTY_FOREIGN_PAYMENT: ForeignPaymentDraft = { currency: "", amount: "", fee: "", rate: null };

/** The home amount for a draft that only has a rate, as the form's text. */
export function draftHomeAmount(draft: ForeignPaymentDraft): string {
  if (!draft.rate) return "";
  return homeAmountFromRate({
    originalAmount: draft.amount,
    rate: draft.rate.value,
    rateBase: draft.rate.base,
    feeAmount: draft.fee,
  })?.toFixed(2) ?? "";
}

export function ForeignPaymentFields({
  draft,
  onChange,
  onRemove,
  currency,
  lastCurrency,
  homeCurrency,
  homeAmount,
  type,
  amountInput,
}: {
  draft: ForeignPaymentDraft;
  onChange: (draft: ForeignPaymentDraft) => void;
  onRemove: () => void;
  currency: string;
  lastCurrency: string | null;
  homeCurrency: string;
  homeAmount: string;
  type: TransactionType;
  amountInput: RefObject<HTMLInputElement | null>;
}) {
  const options = useMemo(() => {
    const names = new Intl.DisplayNames("en-GB", { type: "currency" });
    const common = SUPPORTED_CURRENCIES.map(({ code }) => code as string).sort(
      (a, b) => Number(b === "USD") - Number(a === "USD"),
    );
    return [...new Set([...(lastCurrency ? [lastCurrency] : []), ...common, ...ORIGINAL_CURRENCIES])]
      .filter((code) => code !== homeCurrency || code === currency)
      .map((code) => ({ code, label: `${code} · ${names.of(code)}` }));
  }, [currency, homeCurrency, lastCurrency]);

  const home = currencySymbol(homeCurrency);
  const step = String(10 ** -originalCurrencyDecimals(currency));
  const feeTooLarge = Number(draft.fee) > 0 && Number(homeAmount) > 0 && Number(draft.fee) >= Number(homeAmount);
  const rate = exchangeRate({ amount: homeAmount, feeAmount: draft.fee, originalAmount: draft.amount });
  const showFee = type !== "income" || draft.fee !== "";

  return (
    <div className="space-y-3 rounded-xl border border-border/60 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="original-currency">Currency</Label>
          <Select value={currency} onValueChange={(value) => onChange({ ...draft, currency: value })}>
            <SelectTrigger id="original-currency"><SelectValue /></SelectTrigger>
            <SelectContent>
              {options.map(({ code, label }) => (
                <SelectItem key={code} value={code}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="original-amount">
            {type === "income" ? "Amount received" : "Amount sent"} ({currencySymbol(currency)})
          </Label>
          <Input
            ref={amountInput}
            id="original-amount"
            type="number"
            inputMode="decimal"
            step={step}
            min={step}
            placeholder={(0).toFixed(originalCurrencyDecimals(currency))}
            className="tabular-nums"
            value={draft.amount}
            onChange={(event) => onChange({ ...draft, amount: event.target.value })}
            required
          />
        </div>
        {draft.rate && (
          <div className="space-y-1.5">
            <Label htmlFor="exchange-rate">
              Rate ({draft.rate.base === "home" ? `${currency} for 1 ${homeCurrency}` : `${homeCurrency} for 1 ${currency}`})
            </Label>
            <Input
              id="exchange-rate"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              className="tabular-nums"
              value={draft.rate.value}
              onChange={(event) =>
                onChange({ ...draft, rate: { base: draft.rate!.base, value: event.target.value } })
              }
              required
            />
          </div>
        )}
        {showFee && (
          <div className="space-y-1.5">
            <Label htmlFor="fee-amount">Fee included ({home}, optional)</Label>
            <Input
              id="fee-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              className="tabular-nums"
              aria-invalid={feeTooLarge || undefined}
              aria-describedby="exchange-rate-line"
              value={draft.fee}
              onChange={(event) => onChange({ ...draft, fee: event.target.value })}
            />
          </div>
        )}
      </div>

      <p id="exchange-rate-line" aria-live="polite" className="text-sm tabular-nums empty:hidden">
        {feeTooLarge ? (
          <span className="text-destructive">The fee must be less than the total.</span>
        ) : rate ? (
          <>
            {formatExchangeRate(rate, currency, homeCurrency)},{" "}
            {Number(draft.fee) > 0
              ? `includes ${formatCurrency(Number(draft.fee), homeCurrency)} fee`
              : "including any bank charges"}
          </>
        ) : null}
      </p>

      <div className="flex flex-wrap gap-x-4">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-9 px-0 text-muted-foreground"
          onClick={() => onChange({ ...draft, rate: draft.rate ? null : { value: "", base: "home" } })}
        >
          {draft.rate ? "Enter the real total instead" : "Only know the rate?"}
        </Button>
        {draft.rate && (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-9 px-0 text-muted-foreground"
            onClick={() =>
              onChange({
                ...draft,
                rate: { value: "", base: draft.rate!.base === "home" ? "original" : "home" },
              })
            }
          >
            Use {draft.rate.base === "home" ? `${homeCurrency} for 1 ${currency}` : `${currency} for 1 ${homeCurrency}`}
          </Button>
        )}
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-9 px-0 text-muted-foreground"
          onClick={onRemove}
        >
          Remove other currency
        </Button>
      </div>
    </div>
  );
}
