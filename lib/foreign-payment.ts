import { originalAmountText, originalCurrencyDecimals } from "@sika/core/foreign-payment";

/** A plain "$" always means US dollars; other dollars keep their own prefix. */
function money(currency: string, minimumFractionDigits: number, maximumFractionDigits = minimumFractionDigits) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    currencyDisplay: currency === "USD" ? "narrowSymbol" : "symbol",
    minimumFractionDigits,
    maximumFractionDigits,
  });
}

export function currencySymbol(currency: string): string {
  return money(currency, 0).formatToParts(1).find((part) => part.type === "currency")?.value ?? currency;
}

/** An original amount in its own currency: $500.00, JP¥1,235, KWD 1.234. */
export function formatOriginalAmount(amount: number, currency: string): string {
  return money(currency, originalCurrencyDecimals(currency))
    .format(originalAmountText(amount, currency) as `${number}`);
}

/** The rate the way a receipt prints it: £1 = $1.2680, or $1 = NGN 1,550.0000 when that reads better. */
export function formatExchangeRate(rate: number, originalCurrency: string, homeCurrency: string): string {
  const [base, quote, value] = rate > 10
    ? [originalCurrency, homeCurrency, rate]
    : [homeCurrency, originalCurrency, 1 / rate];
  return `${money(base, 0).format(1)} = ${money(quote, 4).format(value)}`;
}
