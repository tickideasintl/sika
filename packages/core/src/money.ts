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
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currencyCode,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const fraction = formatter.formatToParts(Math.abs(minor % 100) / 100)
    .find((part) => part.type === "fraction")?.value;
  return formatter.formatToParts(Math.trunc(minor / 100))
    .map((part) => part.type === "fraction" ? fraction ?? part.value : part.value)
    .join("");
}
