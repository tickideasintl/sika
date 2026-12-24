import { SUPPORTED_CURRENCIES } from "@/lib/currency";

/**
 * Reading amounts and currencies out of files Sika did not write. Nothing here
 * guesses: an amount with two possible readings is refused, and so is a currency
 * that is not the expected one.
 */

const SYMBOL_ALIASES: Record<string, string[]> = {
  CAD: ["C$", "CAD$"],
  AUD: ["AU$", "AUD$"],
  USD: ["USD$"],
  INR: ["RS"],
  KES: ["KSH", "KSHS"],
  GHS: ["₵", "GH¢"],
};

// ISO codes that are also words found in column headings and statements.
const ENGLISH_WORDS = new Set(["ALL", "TOP", "CUP"]);

let knownCurrencies: Map<string, string> | null = null;

/** Every ISO code and English currency name, in capitals, to its code. */
function known() {
  if (!knownCurrencies) {
    const names = new Intl.DisplayNames("en", { type: "currency" });
    knownCurrencies = new Map([["STERLING", "GBP"], ["POUND STERLING", "GBP"], ["POUNDS STERLING", "GBP"]]);
    for (const code of Intl.supportedValuesOf("currency")) {
      knownCurrencies.set((names.of(code) ?? code).toUpperCase(), code);
      if (!ENGLISH_WORDS.has(code)) knownCurrencies.set(code, code);
    }
  }
  return knownCurrencies;
}

function normalize(text: string) {
  return text.trim().toUpperCase().replace(/\.$/, "").replace(/\s+/g, " ");
}

function currencyCode(text: string) {
  const value = normalize(text);
  return known().get(value) ?? known().get(value.replace(/S$/, "")) ?? null;
}

const homeSymbols = new Map<string, Set<string>>();

function symbolsOf(currency: string) {
  let symbols = homeSymbols.get(currency);
  if (!symbols) {
    symbols = new Set(SYMBOL_ALIASES[currency] ?? []);
    for (const [locale, currencyDisplay] of [["en", "narrowSymbol"], ["en-US", "symbol"], ["en-GB", "symbol"]] as const) {
      const symbol = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay })
        .formatToParts(1).find((part) => part.type === "currency")?.value;
      if (symbol) symbols.add(normalize(symbol));
    }
    homeSymbols.set(currency, symbols);
  }
  return symbols;
}

export function isCurrency(text: string, currency: string) {
  const code = currencyCode(text);
  return code ? code === currency : normalize(text) === currency || symbolsOf(currency).has(normalize(text));
}

/** Several currencies share these, so they rule currencies out without naming one. */
export function namesOneCurrency(text: string) {
  return !["$", "¥"].includes(normalize(text));
}

function describeCurrency(text: string) {
  const code = currencyCode(text);
  if (code) return code;
  const matches = SUPPORTED_CURRENCIES.filter((currency) => symbolsOf(currency.code).has(normalize(text)));
  return matches.length === 1 ? matches[0].code : `“${text.trim()}”`;
}

export interface CurrencyCheck {
  /** The first currency stated that is not the expected one. */
  foreign: string | null;
  /** Whether anything named the expected currency. */
  stated: boolean;
}

export function checkCurrencies(statements: (string | null | undefined)[], currency: string): CurrencyCheck {
  const found = statements.filter((text): text is string => Boolean(text?.trim()));
  const others = found.filter((text) => !isCurrency(text, currency));
  const foreign = others.find((text) => currencyCode(text)) ?? others[0];
  return {
    foreign: foreign === undefined ? null : describeCurrency(foreign),
    stated: foreign === undefined && found.some(namesOneCurrency),
  };
}

/** A currency named in a column heading, such as "Amount (GBP)" or "Paid out £". */
export function currencyInHeading(heading: string) {
  const words = heading.split(/[^\p{L}\p{Sc}]+/u).filter(Boolean);
  return words.find((word) => /\p{Sc}/u.test(word) || (word.length === 3 && currencyCode(word))) ?? null;
}

const token = String.raw`\p{L}{0,3}\p{Sc}|[A-Z]{3}\b`;
const beforeAmount = new RegExp(String.raw`^[\s(:+\-–—=]*(${token})[\s):+\-–—=]*\.?\d`, "u");
const afterAmount = new RegExp(String.raw`^[\s(:+\-–—=]*\d[\d.,'’ ]*?\s*(${token})`, "u");

/** The currency written against the amount that starts this text, if any. */
export function currencyBesideAmount(text: string) {
  const found = (beforeAmount.exec(text) ?? afterAmount.exec(text))?.[1];
  return found && (/\p{Sc}/u.test(found) || currencyCode(found)) ? found : null;
}

const currencyLine = /^(?:(?:statement|account|card|billing|base)\s+)?(?:currency|ccy)(?:\s+code)?(?:\s*[:=–—-]\s*|\s+)(.+)$/i;
const currencySentence = /^(?:all\s+|the\s+)?(?:amounts|balances|figures)(?:\s+are)?(?:\s+(?:shown|stated|displayed|expressed|given|quoted))?\s+in\s+(.+)$/i;

/** The currency a line of a statement declares, such as "Currency: USD". */
export function currencyDeclared(line: string) {
  const label = currencyLine.exec(line)?.[1].replace(/[.)\s]+$/, "");
  const sentence = currencySentence.exec(line)?.[1].replace(/[.)\s]+$/, "");
  return [label, label?.split(/\s*[(,/–—-]\s*|\s+/)[0], sentence]
    .find((text) => text && (currencyCode(text) || /^\p{L}{0,3}\p{Sc}$/u.test(text))) ?? null;
}

export class UnreadableAmountError extends Error {
  constructor(raw: string) {
    super(`The amount “${raw.trim()}” could not be read safely. Use a format like 1,234.56`);
  }
}

const plain = /^\d*(?:\.\d{1,2})?$/;
const exactDecimal = /^\d*(?:\.\d{1,2}0*)?$/;
const thousandths = /^\d*\.\d{3}$/;
const thousands = /^[1-9]\d{0,2}([,'’ ])\d{3}(?:\1\d{3})*(\.\d{1,2})?$/;
const lakhs = /^[1-9]\d?(?:,\d{2})+,\d{3}(\.\d{1,2})?$/;

export interface FileAmount {
  value: number;
  currencies: string[];
}

/**
 * Read an amount that has only one sensible reading, or throw. `definedPoint`
 * is for formats that fix the point as the decimal mark (OFX, CAMT.053), where
 * trailing zeros are harmless but a lone comma may itself be a decimal mark.
 * `decimals` is 3 for currencies such as dinars, where 1.234 has one reading.
 */
export function readFileAmount(raw: string, { definedPoint = false, decimals = 2 } = {}): FileAmount {
  const unreadable = () => new UnreadableAmountError(raw);
  let text = raw.trim().replace(/[\u2212\u2013]/g, "-").replace(/\s+/g, " ");
  let minuses = 0;

  const bracketed = /^\((.*)\)$/.exec(text);
  if (bracketed) {
    minuses += 1;
    text = bracketed[1].trim();
  }
  const side = /\d[^\p{L}\d]*\b(CR|DR)\.?$/iu.exec(text)?.[1].toUpperCase();
  if (side) text = text.replace(/\s*(CR|DR)\.?$/i, "");

  const parts = /^(\D*?)(\.?\d[\d.,'’ ]*)(\D*)$/u.exec(text);
  if (!parts) throw unreadable();
  let [, before, number] = parts;
  const after = parts[3];
  // "Rs.50" is fifty rupees, not half of one. After a code, "USD.50" could be either.
  if (number.startsWith(".") && /\p{L}$/u.test(before)) {
    if (currencyCode(before.replace(/[-+(]/g, ""))) throw unreadable();
    before += ".";
    number = number.slice(1);
  }
  number = number.trimEnd();

  minuses += (before + after).split("-").length - 1;
  if (side === "DR") minuses += 1;
  if (minuses > 1 || (side === "CR" && minuses)) throw unreadable();

  const grouped = thousands.exec(number)?.[2] ?? lakhs.exec(number)?.[1];
  const readable = (definedPoint ? exactDecimal : plain).test(number)
    || (decimals === 3 && thousandths.test(number))
    || (thousands.test(number) || lakhs.test(number)) && (!definedPoint || grouped !== undefined);
  if (!readable) throw unreadable();

  const value = Number(number.replace(/[^\d.]/g, ""));
  if (!Number.isFinite(value)) throw unreadable();
  return {
    value: minuses ? -value : value,
    currencies: [before, after].map((part) => part.replace(/[-+]/g, "").trim()).filter(Boolean),
  };
}
