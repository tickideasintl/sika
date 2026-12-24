export const DEFAULT_CURRENCY = "GBP";

export const SUPPORTED_CURRENCIES = [
  { code: "GBP", label: "British Pound" },
  { code: "USD", label: "US Dollar" },
  { code: "EUR", label: "Euro" },
  { code: "NGN", label: "Nigerian Naira" },
  { code: "KES", label: "Kenyan Shilling" },
  { code: "ZAR", label: "South African Rand" },
  { code: "CAD", label: "Canadian Dollar" },
  { code: "AUD", label: "Australian Dollar" },
  { code: "GHS", label: "Ghanaian Cedi" },
  { code: "INR", label: "Indian Rupee" },
] as const;

export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number]["code"];

export function isSupportedCurrency(code: string): code is CurrencyCode {
  return SUPPORTED_CURRENCIES.some((currency) => currency.code === code);
}

// Sika's ledger stores two decimal places, regardless of display currency.
export function toMinorUnits(amount: string | number): number {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(amount));
  if (!match) throw new RangeError("Invalid monetary amount");
  const [, sign, whole, fraction = ""] = match;
  const absolute = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0").slice(0, 2))
    + BigInt(Number(fraction[2] ?? "0") >= 5 ? 1 : 0);
  const minor = Number(sign === "-" ? -absolute : absolute);
  if (!Number.isSafeInteger(minor)) throw new RangeError("Monetary amount is too large");
  return minor;
}

export function fromMinorUnits(minor: number): number {
  if (!Number.isSafeInteger(minor)) throw new RangeError("Invalid minor-unit amount");
  return minor / 100;
}

export function formatMinorUnits(minor: number, currencyCode: string, locale = "en-GB"): string {
  if (!Number.isSafeInteger(minor)) throw new RangeError("Invalid minor-unit amount");
  const absolute = Math.abs(minor);
  const sign = minor < 0 || Object.is(minor, -0) ? "-" : "";
  const decimal = `${sign}${Math.trunc(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}` as `${number}`;
  const fallback = `${currencyCode} ${decimal}`;
  try {
    const fractionDigits = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    const formatter = new Intl.NumberFormat(locale, { style: "currency", currency: currencyCode, ...fractionDigits });
    if (absolute < 2 ** 52) return formatter.format(minor / 100);
    const precisionProbe = "90071992547409.91";
    const supportsExactDecimals = new Intl.NumberFormat("en-US", { useGrouping: false, ...fractionDigits })
      .format(precisionProbe) === precisionProbe;
    return supportsExactDecimals ? formatter.format(decimal) : fallback;
  } catch {
    return fallback;
  }
}
