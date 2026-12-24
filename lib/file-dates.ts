export type DateOrder = "day" | "month";

/** What a date says when read with either order. They differ only for dates like 07/12/2026. */
interface DateReadings {
  day: string | null;
  month: string | null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const time = String.raw`(?:[T\s,]+\d{1,2}:\d{2}\S*(?:\s*[A-Za-z]{2,4})?)?$`;
const yearFirst = new RegExp(String.raw`^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})${time}`);
const digitsOnly = /^(\d{4})(\d{2})(\d{2})$/;
const yearLast = new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.'](\d{4}|\d{2})${time}`);
const dayAndName = new RegExp(String.raw`^(\d{1,2})[-/.\s]?([a-z]{3,9})\.?[-/.,\s]*(\d{4}|\d{2})${time}`, "i");
const nameAndDay = new RegExp(String.raw`^([a-z]{3,9})\.?\s*(\d{1,2}),?\s+(\d{4})${time}`, "i");

function calendarDate(year: string, month: number, day: number) {
  const fullYear = year.length === 2 ? `20${year}` : year;
  const date = new Date(Date.UTC(Number(fullYear), month - 1, day));
  return Number(fullYear) >= 1900 && Number(fullYear) <= 2100
    && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

function namedMonth(name: string) {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
}

function readings(raw: string): DateReadings {
  // QIF pads with spaces, as in "12/ 7'26".
  const text = raw.trim().replace(/\s*([-/.'])\s*/g, "$1");
  const both = (value: string | null) => ({ day: value, month: value });
  let match = yearFirst.exec(text) ?? digitsOnly.exec(text);
  if (match) return both(calendarDate(match[1], Number(match[2]), Number(match[3])));
  match = yearLast.exec(text);
  if (match) {
    const [, first, second, year] = match;
    return {
      day: calendarDate(year, Number(second), Number(first)),
      month: calendarDate(year, Number(first), Number(second)),
    };
  }
  match = dayAndName.exec(text);
  if (match) return both(calendarDate(match[3], namedMonth(match[2]), Number(match[1])));
  match = nameAndDay.exec(text);
  if (match) return both(calendarDate(match[3], namedMonth(match[1]), Number(match[2])));
  return both(null);
}

export interface FileDates {
  order: DateOrder;
  /** Whether the file itself leaves the order open, so the user has to be shown it. */
  ambiguous: boolean;
  /** Whether some dates fit only the order that was not used. */
  mixed: boolean;
  /** A date that changes with the order, and how it is being read. */
  example: { raw: string; date: string } | null;
  read(raw: string): string | null;
  /** The date this would have been with the other order, when that is a different real date. */
  other(raw: string): string | null;
  /** Why `read` returned nothing. */
  problem(raw: string): string;
}

/**
 * Read every date in a file one way. A date such as 25/12/2026 settles the order
 * for the whole file; without one, `chosen` decides and `fallback` is only a
 * first suggestion.
 */
export function readFileDates(
  raws: string[],
  { chosen, fallback }: { chosen?: DateOrder; fallback: DateOrder },
): FileDates {
  const all = raws.map((raw) => ({ raw, ...readings(raw) }));
  const dayOnly = all.some(({ day, month }) => day && !month);
  const monthOnly = all.some(({ day, month }) => month && !day);
  const open = all.find(({ day, month }) => day && month && day !== month);
  const mixed = dayOnly && monthOnly;
  const ambiguous = mixed || Boolean(open && !dayOnly && !monthOnly);
  const order = ambiguous || dayOnly === monthOnly ? chosen ?? fallback : dayOnly ? "day" : "month";
  return {
    order,
    ambiguous,
    mixed,
    example: open ? { raw: open.raw.trim(), date: open[order]! } : null,
    read: (raw) => readings(raw)[order],
    other: (raw) => {
      const both = readings(raw);
      return both.day && both.month && both.day !== both.month
        ? both[order === "day" ? "month" : "day"]
        : null;
    },
    problem: (raw) => {
      const { day, month } = readings(raw);
      return day || month
        ? `The date “${raw.trim()}” cannot be read ${order === "day" ? "day" : "month"} first`
        : `The date “${raw.trim()}” could not be read`;
    },
  };
}

/** Month first is the habit where US dollars are used; elsewhere day first is likelier. */
export function likelyDateOrder(currency: string): DateOrder {
  return currency === "USD" ? "month" : "day";
}
