import { MAX_INTEREST_BUCKETS, sumInterestBreakdown, type InterestBucket } from "@/lib/debt-interest";
import { toCents } from "@/lib/debt-statement-payments";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { checkCurrencies, currencyBesideAmount, currencyDeclared, type CurrencyCheck } from "@/lib/file-currency";
import { parseCsvLine } from "@/lib/transaction-import";

const dateLabels = {
  periodStart: ["period start(?: date)?", "statement (?:period )?start(?: date)?", "billing period start(?: date)?", "from date"],
  periodEnd: ["period end(?: date)?", "statement (?:period )?end(?: date)?", "billing period end(?: date)?", "to date"],
  statementDate: ["statement date", "date of (?:this )?statement", "(?:this )?statement (?:issued|produced)(?: on)?", "statement as at"],
  dueDate: ["(?:minimum )?payment due(?: date| by)?", "due date", "payment date", "pay(?:ment)? (?:is due )?by"],
};

const amountLabels = {
  openingBalance: ["opening balance", "previous (?:statement )?balance", "last statement balance", "balance (?:from (?:your |the )?previous statement|brought forward|at (?:the )?start)"],
  closingBalance: ["closing balance", "new (?:statement )?balance(?: due)?", "statement balance", "total (?:new balance|balance due)", "outstanding balance", "balance (?:carried forward|at (?:the )?end)"],
  paymentsAndCredits: ["(?:total )?payments (?:and|&) (?:other )?credits"],
  payments: ["(?:total )?payments(?: received| made| to your account)?", "payment received", "repayments(?: received| made)?"],
  credits: ["(?:other |total )?credits", "(?:total )?refunds"],
  newSpending: ["(?:total (?:of )?)?(?:new )?(?:spending|purchases|spend)", "new (?:transactions|activity)", "purchases (?:and|&) advances"],
  interestCharged: ["(?:total )?interest (?:charged|applied|added|this (?:period|month|statement))", "interest charges", "interest"],
  feesCharged: ["(?:total )?fees(?: charged| applied| added| this period)?", "(?:total )?charges(?: and fees)?"],
  minimumPayment: ["minimum (?:monthly )?(?:payment|amount)(?: due| required)?", "minimum repayment"],
  creditLimit: ["(?:total )?credit limit"],
  monthlySpendLimit: ["monthly spend(?:ing)? limit"],
  balanceSubjectToInterest: ["balance subject to interest(?: rate)?", "interest[- ]bearing balance"],
  principalPaid: ["principal (?:paid|repaid)", "capital (?:paid|repaid)", "repayment of (?:principal|capital)"],
  interestPaid: ["interest (?:paid|repaid)"],
};

type DateField = keyof typeof dateLabels;
type AmountField = keyof typeof amountLabels;
export type DebtStatementImportField = DateField | AmountField | "apr";

type InterestForecast = {
  type: "purchases" | "cash_advance";
  balance: number;
  monthlyRate: number;
  annualRate: number;
  estimatedInterest: number;
};

export type DebtStatementImportPreview = {
  fields: Partial<Record<DateField, string> & Record<AmountField, number>>;
  aprs: number[];
  interestBreakdown: InterestBucket[];
  interestCredits: number[];
  interestForecast: InterestForecast[];
  incompleteRepayments: boolean;
  missing: DebtStatementImportField[];
  confidence: "high" | "partial" | "none";
  multiplePeriods: boolean;
  currency: CurrencyCheck;
};

const months = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const dateToken = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.\\-]\\d{1,2}(?:[/.\\-]\\d{2,4})?|\\d{1,2}(?:st|nd|rd|th)?[ -]+(?:${months})(?:[ ,.-]+\\d{2,4})?)`;
const fullDate = new RegExp(`^(${dateToken})(?![\\p{L}\\d])`, "iu");
const dateRange = new RegExp(`^(${dateToken})\\s*(?:[–—-]|to|through)\\s*(${dateToken})(?![\\p{L}\\d])`, "iu");
const rangeLabel = /^(?:(?:statement|billing|reporting|account) (?:period|cycle)|period(?: covered)?)(?:\s*[:–—-]\s*|\s+|$)(?:from\s+)?/i;
const moneyToken = /[+-]?\s*(?:£|GBP\s*)?\s*[+-]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?(?![\d.,]|\s*%)/i;
const signedMoneyToken = `\\s*(\\()?(${moneyToken.source})(-|\\s*(?:\\)|CR\\b|DR\\b|-(?!\\s*(?:£|GBP|\\d))))?`;
const percentage = /\b\d+(?:\.\d+)?\s*%/g;
const annotatedAmount = new RegExp(`^${signedMoneyToken}\\s*\\(\\s*${percentage.source}\\s*\\)\\s*$`, "i");
const forecastHeading = /^balance value monthly rate estimated interest\b/i;
const forecastRow = new RegExp(`^(purchases?|cash)\\s+(${moneyToken.source})\\s+(\\d+(?:\\.\\d+)?)\\s*%\\s+(${moneyToken.source})`, "i");
const interestTransaction = new RegExp(
  `^${dateToken}\\s+(?:(?:purchases?|cash(?: advance)?)\\s+)?(?:\\*finance charge\\*|finance charge|interest charged)\\s+(?<amount>${signedMoneyToken})\\s*$`,
  "i",
);

function parseDate(value: string, fallbackYear?: number) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const named = /^(\d{1,2})(?:st|nd|rd|th)?[ -]+([a-z]+)(?:[ ,.-]+(\d{2,4}))?$/i.exec(value);
  const numeric = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/.exec(value);
  const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const day = Number(iso?.[3] ?? named?.[1] ?? numeric?.[1]);
  const month = named ? monthNames.indexOf(named[2].slice(0, 3).toLowerCase()) + 1 : Number(iso?.[2] ?? numeric?.[2]);
  const yearText = iso?.[1] ?? named?.[3] ?? numeric?.[3];
  const year = yearText ? Number(yearText) + (yearText.length === 2 ? 2000 : 0) : fallbackYear;
  if (!year || year < 1900 || year > 9999) return;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() + 1 === month && date.getUTCDate() === day) {
    return { iso: date.toISOString().slice(0, 10), year, explicitYear: Boolean(yearText) };
  }
}

function readRange(value: string, year?: number) {
  const match = dateRange.exec(value);
  if (!match) return;
  let end = parseDate(match[2], year);
  const explicitStart = parseDate(match[1]);
  if (!end && explicitStart) end = parseDate(match[2], explicitStart.year);
  if (!end) return;
  let start = parseDate(match[1], end.year);
  if (start && start.iso > end.iso) {
    if (!start.explicitYear) start = parseDate(match[1], end.year - 1);
    else if (!end.explicitYear) end = parseDate(match[2], end.year + 1);
  }
  if (start && end && start.iso <= end.iso) return [start.iso, end.iso] as const;
}

const summaryAmount = new RegExp(`^(?:${Object.values(amountLabels).flat().join("|")})(?![\\p{L}\\d])(.*)$`, "iu");

/** Currencies named by the statement itself, leaving out purchases made in another one. */
function statedCurrencies(lines: string[]) {
  return lines.flatMap((line, index) => {
    const rest = summaryAmount.exec(line)?.[1];
    // The figure can sit on the line after its label.
    const amount = rest === undefined || /\d/.test(rest) ? rest : `${rest} ${lines[index + 1] ?? ""}`;
    return [currencyDeclared(line), amount === undefined ? null : currencyBesideAmount(amount)];
  });
}

function readMoney(value: string) {
  // "1 234.56" and "1'234.56" would otherwise be read as 1.
  if (/^\D*\d{1,3}(?:[ '’]\d{3})+(?:[.,]\d{2})?(?![\d.,])/.test(value)) return;
  const date = fullDate.exec(value.trimStart())?.[1];
  if (date && !/^\d{1,2}\.\d{1,2}$/.test(date) && parseDate(date, 2000)) return;
  const match = new RegExp(`^${signedMoneyToken}`, "i").exec(value);
  if (!match) return;
  const number = Number(match[2].replace(/GBP|[£,\s]/gi, ""));
  if (!Number.isFinite(number) || Math.abs(number) >= 10_000_000_000) return;
  return match[1] || ["CR", "-"].includes(match[3]?.trim().toUpperCase())
    ? -Math.abs(number)
    : number;
}

function readPostedInterest(lines: string[]) {
  let cents = 0;
  for (const line of lines) {
    const amount = interestTransaction.exec(line)?.groups?.amount;
    const charge = amount == null ? undefined : readMoney(amount);
    if (charge != null && charge > 0) cents += Math.round(charge * 100);
  }
  return cents > 0 ? cents / 100 : undefined;
}

function labelValue(lines: string[], labels: string[], parse: (value: string) => void) {
  const pattern = new RegExp(`^(?:${labels.join("|")})(?:\\s*\\((?:£|GBP)\\))?(?:\\s*[:–—=]\\s*|\\s+|$)(.*)$`, "i");
  for (const [index, line] of lines.entries()) {
    const match = pattern.exec(line);
    if (match) parse(match[1] || lines[index + 1] || "");
  }
}

function normalizeLines(text: string) {
  const lines = text.replace(/\u2212/g, "-").split(/\r?\n/).map((line) =>
    line.trim().replace(/[^\S\n]+/g, " "),
  ).filter(Boolean);
  // Support issuer summary exports in both label,value and header/record form.
  const first = parseCsvLine(lines[0] ?? "");
  const headers = first.map((header) => header.replace(/_/g, " "));
  const headerText = headers.join(" ").toLowerCase();
  if (headers.length >= 3 && /balance/.test(headerText) && /period|statement date/.test(headerText)) {
    const records = lines.slice(1).map(parseCsvLine).filter((row) => row.length === headers.length);
    if (records.length) {
      return {
        lines: headers.map((label, i) => `${label}: ${records[0][i]}`),
        multipleRecords: records.length > 1,
      };
    }
  }
  return {
    lines: lines.map((line) => {
      if (!/^[a-z"]/i.test(line)) return line;
      const row = parseCsvLine(line);
      return row.length === 2 && /^[a-z][^:£\d]*$/i.test(row[0])
        ? `${row[0].replace(/_/g, " ")}: ${row[1]}`
        : line;
    }),
    multipleRecords: false,
  };
}

function readAprs(lines: string[]) {
  const aprs = new Set<number>();
  const interestBreakdown: InterestBucket[] = [];
  const interestCredits: number[] = [];
  const interestForecast: InterestForecast[] = [];
  let chargesFirst = false;
  let inForecast = false;
  for (const line of lines) {
    if (forecastHeading.test(line)) {
      inForecast = true;
      continue;
    }
    if (inForecast && /^(?:purchases?|cash)\b/i.test(line)) {
      const row = forecastRow.exec(line);
      if (row) {
        const type = /^cash$/i.test(row[1]) ? "cash_advance" : "purchases";
        const balance = readMoney(row[2]);
        const monthlyRate = Number(row[3]);
        const estimatedInterest = readMoney(row[4]);
        const annualRate = Number((((1 + monthlyRate / 100) ** 12 - 1) * 100).toFixed(2));
        if (balance != null && estimatedInterest != null && Number.isFinite(annualRate) &&
          !interestForecast.some((item) => item.type === type && item.balance === balance &&
            item.monthlyRate === monthlyRate && item.estimatedInterest === estimatedInterest)) {
          interestForecast.push({ type, balance, monthlyRate, annualRate, estimatedInterest });
        }
      }
      continue;
    }
    inForecast = false;

    const basisHeading = line.search(/balance subject to interest|interest[- ]bearing balance/i);
    const chargeHeading = line.search(/interest (?:charged|amount|charge)/i);
    if (basisHeading >= 0 && chargeHeading >= 0) chargesFirst = chargeHeading < basisHeading;

    const row = /^(purchases?|(?:retail|card) purchases?|balance transfers?|cash (?:advances?|withdrawals?|transactions?)|promotional(?: balances?| rate)?|standard rate|loan interest)\b/i.exec(line);
    if (!row && !/\bAPR\b|\bannual percentage rate\b/i.test(line)) continue;
    const rates = [...line.matchAll(percentage)].map((rate) => Number.parseFloat(rate[0]));
    if (rates.length === 1 || !row) rates.forEach((apr) => aprs.add(apr));
    if (rates.length !== 1 || !row) continue;
    const [apr] = rates;
    const cells = line.slice(row[0].length).replace(percentage, " ").replace(/[,;|](?=\s|£)/g, " ");
    const values = [...cells.matchAll(new RegExp(signedMoneyToken, "gi"))].map((amount) => readMoney(amount[0]));
    if (values.length !== 2) continue;
    const [basis, interest] = chargesFirst ? [values[1], values[0]] : values;
    if (basis == null || basis < 0 || interest == null) continue;
    if (interest < 0) {
      interestCredits.push(interest);
      continue;
    }
    if (interestBreakdown.length >= MAX_INTEREST_BUCKETS) continue;
    const label = row[0].toLowerCase();
    const type = label.includes("purchase") ? "purchases"
      : label.startsWith("balance") ? "balance_transfer"
      : label.startsWith("cash") ? "cash_advance"
      : label.startsWith("promotional") ? "promotional"
      : "other";
    if (interestBreakdown.some((bucket) => bucket.type === type && bucket.apr === apr &&
      bucket.balanceSubjectToInterest === basis && bucket.interestCharged === interest)) continue;
    interestBreakdown.push({ type, apr, balanceSubjectToInterest: basis, interestCharged: interest });
  }
  return { aprs: [...aprs], interestBreakdown, interestCredits, interestForecast };
}

// Capital on Tap prints every component, including zeroes. Leave an aggregate
// unread if a component is damaged instead of silently reporting a partial sum.
function readAccountActivity(lines: string[], fields: DebtStatementImportPreview["fields"]) {
  function cents(label: string) {
    let result: number | undefined;
    labelValue(lines, [label], (value) => { result ??= readMoney(value); });
    return result == null ? undefined : toCents(result);
  }

  const spend = cents("card spend");
  const transfers = cents("transfers & atms");
  if (spend != null && transfers != null && spend + transfers >= 0) {
    fields.newSpending = (spend + transfers) / 100;
  }

  const payments = [
    "direct debit", "debit card", "instant bank transfer", "manual bank transfer",
    "smart repay", "savings to credit transfer", "other repayment",
  ].map(cents);
  if (payments.every((payment) => payment != null)) {
    // Repayments reduce the debt. A returned debit offsets money paid.
    const paid = payments.reduce((sum, value) => sum - value, 0);
    if (paid >= 0) fields.payments = paid / 100;
  }

  const points = cents("point redemption");
  const adjustment = cents("adjustments");
  const fees = cents("other charges \\(fee\\)");
  if (adjustment == null) return;
  if (points != null && points <= 0) {
    fields.credits = (Math.max(0, -adjustment) - points) / 100;
  }
  // Debit adjustments increase the balance, like other charges.
  if (fees != null && fees >= 0) {
    fields.feesCharged = (fees + Math.max(0, adjustment)) / 100;
  }
}

export function parseDebtStatement(text: string, currency: string = DEFAULT_CURRENCY): DebtStatementImportPreview {
  const { lines: normalized, multipleRecords } = normalizeLines(text);
  // Unmapped PDF glyphs can split a label, sign or number. Keep the row
  // in place so a label above it cannot pick up the next unrelated value.
  const readable = normalized.map((line) => line.includes("\0") ? "" : line);
  const hasAccountActivity = readable.some((line) => /^capital on tap points accrued/i.test(line)) ||
    (readable.some((line) => /^spending activity$/i.test(line)) &&
      readable.some((line) => /^repayment activity$/i.test(line)));
  // Rewards dates, individual cardholder totals and monthly rate examples
  // below the account summary aren't statement figures.
  const summaryEnd = hasAccountActivity ? readable.findIndex((line) =>
    /^(?:rewards plan|annual fee|payment date|account statement|expense statement for)\b/i.test(line),
  ) : -1;
  const lines = summaryEnd < 0 ? readable : readable.slice(0, summaryEnd);
  const fields: DebtStatementImportPreview["fields"] = {};
  const ends = new Set<string>();

  for (const key of Object.keys(dateLabels) as DateField[]) {
    labelValue(lines, dateLabels[key], (value) => {
      const token = fullDate.exec(value)?.[1];
      const date = token ? parseDate(token) : undefined;
      if (!date) return;
      fields[key] ??= date.iso;
      if (key === "periodEnd") ends.add(date.iso);
    });
  }

  const year = fields.statementDate ? Number(fields.statementDate.slice(0, 4)) : undefined;
  for (const [index, line] of readable.entries()) {
    const label = rangeLabel.exec(line);
    const value = (label ? line.slice(label[0].length) || readable[index + 1] : line) ?? "";
    const range = readRange(value.replace(/^from\s+/i, ""), year);
    if (!range) continue;
    ends.add(range[1]);
    if (index < lines.length) {
      fields.periodStart ??= range[0];
      fields.periodEnd ??= range[1];
    }
  }
  const end = fields.periodEnd ?? fields.statementDate;
  if (!fields.periodStart && end) {
    labelValue(lines, ["date of (?:your |the )?previous statement", "previous statement date"], (value) => {
      const token = fullDate.exec(value)?.[1];
      const previous = token ? parseDate(token) : undefined;
      if (!previous || previous.iso >= end) return;
      const nextDay = new Date(`${previous.iso}T00:00:00Z`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      fields.periodStart ??= nextDay.toISOString().slice(0, 10);
      fields.periodEnd ??= end;
    });
  }
  for (const key of Object.keys(amountLabels) as AmountField[]) {
    if (hasAccountActivity && key === "newSpending") continue;
    labelValue(lines, amountLabels[key], (value) => {
      if (key === "newSpending" && value.search(percentage) >= 0 && !annotatedAmount.test(value)) return;
      const amount = readMoney(value);
      if (amount == null) return;
      if (key === "openingBalance" || key === "closingBalance") fields[key] ??= amount;
      else if (key === "paymentsAndCredits" || key === "payments" || key === "credits") fields[key] ??= Math.abs(amount);
      else if (amount >= 0) fields[key] ??= amount;
    });
  }
  if (hasAccountActivity) readAccountActivity(lines, fields);
  // A damaged row may be a forecast heading, a column order or one of
  // several interest charges. Only trust directly labelled figures in
  // that case. Even one missing charge can turn interest into inferred fees.
  const interestLines = lines.includes("") ? [] : lines;
  const { aprs, interestBreakdown, interestCredits, interestForecast } = readAprs(interestLines);
  if (fields.interestCharged == null && !interestBreakdown.length) {
    const postedInterest = readPostedInterest(interestLines);
    if (postedInterest != null) fields.interestCharged = postedInterest;
  }
  const interest = fields.interestCharged ?? sumInterestBreakdown(interestBreakdown)?.interestCharged ?? 0;
  const reportedFees = fields.feesCharged ?? 0;
  labelValue(interestLines, ["total of charges and adjustments"], (value) => {
    const amount = readMoney(value);
    if (amount == null) return;
    const remainder = Math.round((amount - interest - reportedFees) * 100) / 100;
    if (remainder >= 0) fields.feesCharged ??= remainder;
    else if (fields.paymentsAndCredits == null) fields.credits ??= -remainder;
  });
  const missing: DebtStatementImportField[] = [
    ...([...Object.keys(dateLabels), ...Object.keys(amountLabels)] as (DateField | AmountField)[])
      .filter((field) => field !== "monthlySpendLimit" && fields[field] == null),
    ...(aprs.length ? [] : ["apr" as const]),
  ];
  const confidence = fields.periodStart && fields.periodEnd && fields.openingBalance != null &&
    fields.closingBalance != null ? "high" : Object.keys(fields).length || aprs.length ? "partial" : "none";

  return {
    fields, aprs, interestBreakdown, interestCredits, interestForecast, missing, confidence,
    incompleteRepayments: hasAccountActivity && (fields.payments == null || fields.credits == null),
    multiplePeriods: multipleRecords || ends.size > 1,
    currency: checkCurrencies(statedCurrencies(normalized), currency),
  };
}
