// Every current ISO 4217 currency a payment can be sent or received in. Kept apart
// from SUPPORTED_CURRENCIES, which is the list a workspace can keep its books in.
export const ORIGINAL_CURRENCIES: readonly string[] = (
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD " +
  "CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP " +
  "GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD " +
  "KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN " +
  "NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP " +
  "SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND " +
  "VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG"
).split(" ");

// Listed rather than read from Intl, which rounds forints and rupiah to whole units.
const NO_DECIMALS = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ");
const THREE_DECIMALS = "BHD IQD JOD KWD LYD OMR TND".split(" ");

export function isOriginalCurrency(code: string): boolean {
  return ORIGINAL_CURRENCIES.includes(code);
}

export function originalCurrencyDecimals(code: string): number {
  if (NO_DECIMALS.includes(code)) return 0;
  return THREE_DECIMALS.includes(code) ? 3 : 2;
}

function parseDecimal(value: string | number) {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(String(value).trim());
  if (!match || !(match[1] || match[2])) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  return { units: BigInt(match[1] + fraction), scale: fraction.length };
}

/** Whether an amount needs no more decimal places than allowed. */
export function fitsDecimals(amount: string | number, decimals: number): boolean {
  const parsed = parseDecimal(amount);
  return parsed !== null && parsed.scale <= decimals;
}

/** A stored original amount as plain text with its own currency's decimals. */
export function originalAmountText(amount: string | number, currency: string): string {
  const [whole, fraction = ""] = String(amount).split(".");
  const decimals = originalCurrencyDecimals(currency);
  return decimals ? `${whole}.${fraction.padEnd(decimals, "0").slice(0, decimals)}` : whole;
}

/**
 * Home currency paid for one unit of the original currency, leaving out the fee.
 * For display only: totals always use the recorded amount, never this.
 */
export function exchangeRate(payment: {
  amount: string | number;
  feeAmount?: string | number | null;
  originalAmount?: string | number | null;
}): number | null {
  const converted = Math.round(Number(payment.amount) * 100) - Math.round(Number(payment.feeAmount ?? 0) * 100);
  const rate = converted / 100 / Number(payment.originalAmount ?? 0);
  return converted > 0 && Number.isFinite(rate) && rate > 0 ? Number(rate.toPrecision(12)) : null;
}

const powerOfTen = (exponent: number) => BigInt("1" + "0".repeat(exponent));

/**
 * The full home amount when only the rate is known, fee included. Rounded once,
 * to the nearest hundredth with halves away from zero.
 */
export function homeAmountFromRate(payment: {
  originalAmount: string | number;
  rate: string | number;
  /** The currency the rate is quoted for one unit of. */
  rateBase: "home" | "original";
  feeAmount?: string | number | null;
}): number | null {
  const original = parseDecimal(payment.originalAmount);
  const rate = parseDecimal(payment.rate);
  const fee = payment.feeAmount == null || payment.feeAmount === "" ? null : parseDecimal(payment.feeAmount);
  const zero = BigInt(0);
  if (!original || !rate || original.units <= zero || rate.units <= zero) return null;

  const hundred = BigInt(100);
  const [numerator, denominator] = payment.rateBase === "home"
    ? [original.units * hundred * powerOfTen(rate.scale), rate.units * powerOfTen(original.scale)]
    : [original.units * hundred * rate.units, powerOfTen(original.scale + rate.scale)];
  const two = BigInt(2);
  const converted = (numerator * two + denominator) / (denominator * two);
  const total = Number(converted) + (fee ? Math.round(Number(payment.feeAmount) * 100) : 0);
  return converted > zero && Number.isSafeInteger(total) ? total / 100 : null;
}
