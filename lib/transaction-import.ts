import { fitsDecimals, isOriginalCurrency, originalCurrencyDecimals } from "@sika/core/foreign-payment";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { transactionCreateSchema } from "@/lib/db/validation";
import { checkCurrencies, currencyInHeading, namesOneCurrency, readFileAmount, UnreadableAmountError, type FileAmount } from "@/lib/file-currency";
import { likelyDateOrder, readFileDates, type DateOrder, type FileDates } from "@/lib/file-dates";
import { findImportLayout, type ImportLayout } from "@/lib/import-layouts";

export type TransactionImportField =
  | "date"
  | "amount"
  | "debit"
  | "credit"
  | "type"
  | "category"
  | "payee"
  | "notes"
  | "tags"
  | "externalId"
  | "originalCurrency"
  | "originalAmount"
  | "includedFee"
  | "addedFee";

export const TRANSACTION_IMPORT_FIELDS: TransactionImportField[] = [
  "date", "amount", "debit", "credit", "type", "category", "payee", "notes", "tags", "externalId",
  "originalCurrency", "originalAmount", "includedFee", "addedFee",
];

export const UNMAPPED_IMPORT_COLUMN = "__unmapped__";

export type TransactionImportMapping = Partial<Record<TransactionImportField, string | null>>;

export type TransactionImportFormat = "csv" | "ofx" | "qif" | "camt053";

export interface TransactionImportPreviewRow {
  lineNumber: number;
  source: Record<string, string>;
  mapped: Partial<Record<TransactionImportField, string>>;
  normalized: Omit<TransactionImportValidatedRow, "lineNumber"> | null;
  valid: boolean;
  errors: string[];
  /** The currency this row states, when it is not the one it would be read as. */
  foreignCurrency: string | null;
  /** Whether the file names the currency of this row. */
  currencyStated: boolean;
}

export interface TransactionImportValidatedRow {
  lineNumber: number;
  amount: number;
  date: string;
  type: "expense" | "giving" | "income";
  category: string;
  payee: string | null;
  notes: string | null;
  tags: string[];
  externalId: string | null;
  receiptStorageId: null;
  originalCurrency?: string | null;
  originalAmount?: number | null;
  feeAmount?: number | null;
  /** The fee inside `amount`, in the home currency. A transfer moves the rest. */
  fee?: number;
}

export interface TransactionImportDates extends Pick<FileDates, "order" | "ambiguous" | "mixed" | "example"> {
  /**
   * What a row's date would be with day and month swapped, by line number. Rows
   * imported before under the other reading are recognised by it.
   */
  swapped: Record<number, string>;
}

export interface TransactionImportAnalysis {
  /** The known file this looks like, if any. */
  layout: string | null;
  dates: TransactionImportDates;
  headers: string[];
  mappings: TransactionImportMapping;
  requiredFields: TransactionImportField[];
  previewRows: TransactionImportPreviewRow[];
  validRows: TransactionImportValidatedRow[];
  totalRows: number;
  validRowCount: number;
  invalidRowCount: number;
  missingRequiredMappings: TransactionImportField[];
  /** Rows refused because they state another currency. */
  foreignCurrencies: { currency: string; rows: number }[];
  /** Rows that can be imported but whose currency the file does not name. */
  unstatedCurrencyRows: number;
}

/** What the review needs to say about currency, for any format. */
export function summarizeCurrencies(previewRows: TransactionImportPreviewRow[]) {
  const foreign = new Map<string, number>();
  for (const { foreignCurrency } of previewRows) {
    if (foreignCurrency) foreign.set(foreignCurrency, (foreign.get(foreignCurrency) ?? 0) + 1);
  }
  return {
    foreignCurrencies: [...foreign].map(([currency, rows]) => ({ currency, rows })),
    unstatedCurrencyRows: previewRows.filter((row) => row.valid && !row.currencyStated).length,
  };
}

/** Why rows in another currency are left out, or null when there are none. */
export function foreignCurrencyMessage(
  { foreignCurrencies, totalRows }: Pick<TransactionImportAnalysis, "foreignCurrencies" | "totalRows">,
  currency: string,
) {
  if (foreignCurrencies.length === 0) return null;
  const refused = foreignCurrencies.reduce((sum, item) => sum + item.rows, 0);
  const named = foreignCurrencies.map((item) => item.currency).join(", ");
  return refused === totalRows
    ? `This file is in ${named}, but this workspace is in ${currency}. Sika does not convert amounts, so it cannot be imported here.`
    : `${refused} of ${totalRows} rows ${refused === 1 ? "is" : "are"} in ${named}. This workspace is in ${currency} and Sika does not convert amounts, so ${refused === 1 ? "that row" : "those rows"} will not be imported.`;
}

const REQUIRED_FIELDS: TransactionImportField[] = ["date", "amount"];

const HEADER_ALIASES: Record<TransactionImportField, string[]> = {
  date: ["date", "transaction date", "posted date", "payment date"],
  amount: ["amount", "value", "total", "transaction amount"],
  debit: ["debit", "withdrawal", "money out", "paid out"],
  credit: ["credit", "deposit", "money in", "paid in"],
  type: ["type", "transaction type", "entry type"],
  category: ["category", "group", "bucket"],
  payee: ["payee", "merchant", "vendor", "counterparty"],
  notes: ["notes", "note", "description", "memo", "details"],
  tags: ["tags", "labels", "tag"],
  externalId: ["transaction id", "transaction reference", "bank id", "external id"],
  originalCurrency: ["original currency", "foreign currency", "local currency"],
  originalAmount: ["original amount", "foreign amount", "local amount"],
  // Headings rarely say whether a fee is inside the amount, so nobody's is guessed.
  includedFee: [],
  addedFee: [],
};

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

export function parseCsvLine(line: string) {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      values.push(current.trim());
      current = "";
      continue;
    }

    current += char;
  }

  values.push(current.trim());
  return values;
}

function normalizeType(value: string): "expense" | "giving" | "income" {
  const normalized = value.trim().toLowerCase();
  if (normalized === "expense" || normalized === "giving" || normalized === "income") {
    return normalized;
  }
  throw new Error(`Invalid type: ${value}`);
}

function parseTags(value: string) {
  return value
    .split(/[;,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const CURRENCY_COLUMNS = ["currency", "ccy", "account currency", "statement currency", "payment currency"];

/** The column naming the currency of an amount column, preferring its own pair ("Source amount" and "Source currency"). */
function currencyColumnFor(headers: string[], amountHeader: string) {
  const columns = new Map(headers.map((header) => [normalizeHeader(header).replace(/ code$/, ""), header]));
  const base = normalizeHeader(amountHeader);
  const paired = base.replace(/\b(?:amount|value|total)\b.*$/, "currency");
  const names = [...(paired === base ? [] : [paired]), ...CURRENCY_COLUMNS];
  // Beside a billed amount, the transaction's currency is only what the shop charged in.
  if (!/\b(?:billing|billed|settlement|settled|converted)\b/.test(base)) names.push("transaction currency");
  const name = names.find((item) => columns.has(item));
  return name === undefined ? undefined : columns.get(name);
}

/** An unquoted "12,50" or "1,234.56" is split over two columns, pushing the row past the header. */
function amountIsSplit(headers: string[], values: string[], amountHeader: string) {
  const index = headers.indexOf(amountHeader);
  return values.length > headers.length
    && /\d$/.test(values[index] ?? "") && !/[.,]/.test(values[index])
    && /^(?:\d{1,2}|\d{3}(?:\.\d{1,2})?)$/.test(values[index + 1] ?? "");
}

export function inferMappings(headers: string[]): TransactionImportMapping {
  const normalizedHeaders = new Map(headers.map((header) => [normalizeHeader(header), header]));
  const mappings: TransactionImportMapping = {};

  for (const field of Object.keys(HEADER_ALIASES) as TransactionImportField[]) {
    const match = HEADER_ALIASES[field].find((alias) => normalizedHeaders.has(alias));
    if (match) {
      mappings[field] = normalizedHeaders.get(match);
    }
  }

  // One without the other says nothing about a payment.
  if (!mappings.originalCurrency || !mappings.originalAmount) {
    delete mappings.originalCurrency;
    delete mappings.originalAmount;
  }
  return mappings;
}

/** The columns of a known file, leaving out any this version of it does not have. */
function layoutMappings(layout: ImportLayout, headers: string[]) {
  const mappings: TransactionImportMapping = Object.fromEntries(
    Object.entries(layout.mapping).filter(([, header]) => header === null || headers.includes(header)),
  );
  if (!mappings.originalCurrency || !mappings.originalAmount) {
    mappings.originalCurrency = null;
    mappings.originalAmount = null;
    mappings.includedFee = null;
  }
  return mappings;
}

function isTransactionType(value: string) {
  return ["expense", "giving", "income"].includes(value.trim().toLowerCase());
}

function parseCsv(text: string) {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);

  if (lines.length < 2) {
    throw new Error("CSV must include a header row and at least one data row");
  }

  const headers = parseCsvLine(lines[0]);
  const rows = lines.slice(1).map((line, index) => ({
    lineNumber: index + 2,
    values: parseCsvLine(line),
  }));

  return { headers, rows };
}

function mapRow(
  headers: string[],
  values: string[],
  mappings: TransactionImportMapping,
) {
  const source = Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  const mapped: Partial<Record<TransactionImportField, string>> = {};

  for (const field of Object.keys(mappings) as TransactionImportField[]) {
    const header = mappings[field];
    if (!header) continue;
    mapped[field] = source[header] ?? "";
  }

  return { source, mapped };
}

/** The original currency, amount and fee of a row, under the rules for payments typed in by hand. */
function readForeignPayment(
  { mapped }: ReturnType<typeof mapRow>,
  amount: number,
  fee: number,
  currency: string,
): { payment: Pick<TransactionImportValidatedRow, "originalCurrency" | "originalAmount" | "feeAmount">; error?: string } {
  const originalCurrency = mapped.originalCurrency?.trim().toUpperCase() ?? "";
  const rawAmount = /[1-9]/.test(mapped.originalAmount ?? "") ? mapped.originalAmount!.trim() : "";
  // A payment in the home currency is not a foreign one, whatever else the file repeats about it.
  if (originalCurrency === currency || (!originalCurrency && !rawAmount)) return { payment: {} };
  const refuse = (error: string) => ({ payment: {}, error });
  if (!originalCurrency || !rawAmount) {
    return refuse("The original currency and original amount must both be filled in");
  }
  if (!isOriginalCurrency(originalCurrency)) {
    return refuse(`“${mapped.originalCurrency!.trim()}” is not a currency code Sika recognises`);
  }
  const decimals = originalCurrencyDecimals(originalCurrency);
  try {
    const read = readFileAmount(rawAmount, { decimals });
    const { foreign } = checkCurrencies(read.currencies, originalCurrency);
    if (foreign) return refuse(`The original amount is in ${foreign}, not ${originalCurrency}`);
    const originalAmount = Math.abs(read.value);
    if (!fitsDecimals(originalAmount, decimals)) {
      return refuse(`The original amount has too many decimal places for ${originalCurrency}`);
    }
    if (fee >= amount && fee > 0) return refuse("The fee must be less than the full amount");
    return { payment: { originalCurrency, originalAmount, ...(fee > 0 && { feeAmount: fee }) } };
  } catch (error) {
    if (!(error instanceof UnreadableAmountError)) throw error;
    return refuse(error.message);
  }
}

/** The currencies a file names for a fee, in its heading or in a column of its own. */
function feeCurrencies(headers: string[], source: Record<string, string>, feeHeader: string) {
  const heading = currencyInHeading(feeHeader);
  if (heading && namesOneCurrency(heading)) return [heading];
  const own = `${normalizeHeader(feeHeader)} currency`;
  const column = headers.find((header) => normalizeHeader(header) === own) ?? currencyColumnFor(headers, feeHeader);
  return [heading, column === undefined ? null : source[column]];
}

interface MappedRowResult {
  row?: Omit<TransactionImportValidatedRow, "lineNumber">;
  errors: string[];
  foreignCurrency?: string | null;
  currencyStated?: boolean;
}

function validateMappedRow(
  headers: string[],
  values: string[],
  mappings: TransactionImportMapping,
  row: ReturnType<typeof mapRow>,
  currency: string,
  dates: FileDates,
  layout: ImportLayout | null,
): MappedRowResult {
  const { source, mapped } = row;
  const notMoved = layout?.notMoved?.(source);
  if (notMoved) return { errors: [notMoved] };
  const errors: string[] = [];

  if (!mapped.date?.trim()) {
    errors.push("Missing date");
  }
  const hasAmount = Boolean(mapped.amount?.trim());
  // Exports often fill the unused side with a dash.
  const hasDebit = /\d/.test(mapped.debit ?? "");
  const hasCredit = /\d/.test(mapped.credit ?? "");
  if (!hasAmount && !hasDebit && !hasCredit) {
    errors.push("Missing amount, debit, or credit");
  }
  if (hasAmount && (hasDebit || hasCredit)) {
    errors.push("Use either amount or debit/credit columns, not both");
  }

  if (errors.length > 0) {
    return { errors };
  }

  const fields = hasAmount ? ["amount" as const] : [...(hasDebit ? ["debit" as const] : []), ...(hasCredit ? ["credit" as const] : [])];
  const named = fields.flatMap((field) => {
    const header = mappings[field] ?? "";
    const heading = currencyInHeading(header);
    // Beside "GBP amount", a currency column describes the original purchase.
    if (heading && namesOneCurrency(heading)) return [heading];
    const column = currencyColumnFor(headers, header);
    return [heading, column === undefined ? null : source[column]];
  });
  const read: Partial<Record<TransactionImportField, FileAmount>> = {};
  let unreadable: string | null = null;
  for (const field of fields) {
    try {
      const raw = mapped[field] ?? "";
      if (amountIsSplit(headers, values, mappings[field] ?? "")) {
        throw new UnreadableAmountError(`${raw},${values[headers.indexOf(mappings[field] ?? "") + 1]}`);
      }
      read[field] = readFileAmount(raw);
    } catch (error) {
      if (!(error instanceof UnreadableAmountError)) throw error;
      unreadable = error.message;
    }
  }
  const check = checkCurrencies(
    [...named, ...Object.values(read).flatMap((item) => item.currencies)],
    currency,
  );
  const stated = { foreignCurrency: check.foreign, currencyStated: check.stated };
  if (check.foreign) return { errors: [`In ${check.foreign}, not ${currency}`], ...stated };
  if (unreadable) return { errors: [unreadable], ...stated };

  let amount: number;
  let inferredType: "expense" | "income";
  if (hasAmount) {
    const signedAmount = read.amount!.value;
    amount = Math.abs(signedAmount);
    inferredType = signedAmount < 0 ? "expense" : "income";
  } else {
    const debit = Math.abs(read.debit?.value ?? 0);
    const credit = Math.abs(read.credit?.value ?? 0);
    if (debit > 0 && credit > 0) {
      return { errors: ["A row cannot contain both debit and credit amounts"], ...stated };
    }
    amount = debit || credit;
    inferredType = debit > 0 ? "expense" : "income";
  }

  let addedFee = 0;
  if (/[1-9]/.test(mapped.addedFee ?? "")) {
    try {
      const fee = readFileAmount(mapped.addedFee!);
      const { foreign } = checkCurrencies([...fee.currencies, ...feeCurrencies(headers, source, mappings.addedFee!)], currency);
      if (foreign) return { errors: [`The fee is in ${foreign}, not ${currency}`], ...stated };
      if (fee.value < 0) return { errors: ["The fee is below zero, so the total could not be worked out"], ...stated };
      if (/[1-9]/.test(mapped.includedFee ?? "")) {
        return { errors: ["Match a fee that is inside the amount or one on top of it, not both"], ...stated };
      }
      addedFee = fee.value;
    } catch (error) {
      if (!(error instanceof UnreadableAmountError)) throw error;
      return { errors: [error.message], ...stated };
    }
  }

  let includedFee = 0;
  if (!addedFee && /[1-9]/.test(mapped.includedFee ?? "")) {
    try {
      const fee = readFileAmount(mapped.includedFee!);
      // A fee in another currency cannot be shown as part of the home amount, which stays right without it.
      const inHome = !checkCurrencies([...fee.currencies, ...feeCurrencies(headers, source, mappings.includedFee!)], currency).foreign;
      if (inHome) includedFee = Math.abs(fee.value);
    } catch (error) {
      if (!(error instanceof UnreadableAmountError)) throw error;
      return { errors: [error.message], ...stated };
    }
  }

  let type: "expense" | "giving" | "income" = inferredType;
  if (mapped.type?.trim()) {
    try {
      type = normalizeType(mapped.type);
    } catch (error) {
      return { errors: [error instanceof Error ? error.message : "Invalid type"], ...stated };
    }
  }

  if (addedFee) {
    if (amount === 0) type = "expense";
    amount = Math.round((type === "income" ? amount - addedFee : amount + addedFee) * 100) / 100;
    if (amount <= 0) return { errors: ["The fee is as large as the amount received"], ...stated };
  }
  const total = layout?.totalColumn ? source[layout.totalColumn]?.trim() : "";
  if (total && mappings.addedFee) {
    let matches = false;
    try {
      matches = Math.round(Math.abs(readFileAmount(total).value) * 100) === Math.round(amount * 100);
    } catch (error) {
      if (!(error instanceof UnreadableAmountError)) throw error;
    }
    if (!matches) {
      return { errors: [`The amount and fee do not add up to the file’s total of ${total}`], ...stated };
    }
  }

  const date = dates.read(mapped.date ?? "");
  if (!date) return { errors: [dates.problem(mapped.date ?? "")], ...stated };
  const fee = addedFee || includedFee;
  // Money received has already had its fee taken off, so the rate must not take it off again.
  const { payment, error: paymentError } = readForeignPayment(row, amount, type === "income" ? 0 : fee, currency);
  if (paymentError) return { errors: [paymentError], ...stated };
  const payee = [mappings.payee, ...(mappings.payee ? layout?.payeeColumns ?? [] : [])]
    .map((header) => (header ? source[header]?.trim() : "")).find(Boolean);

  const candidate = {
    amount,
    ...payment,
    date,
    type,
    category: mapped.category?.trim() || "Uncategorized",
    payee: payee || null,
    notes: mapped.notes?.trim() ? mapped.notes.trim() : null,
    tags: mapped.tags?.trim() ? parseTags(mapped.tags) : [],
    externalId: mapped.externalId?.trim() || null,
    receiptStorageId: null,
  };

  const parsed = transactionCreateSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      errors: parsed.error.issues.map((issue) => issue.message),
      ...stated,
    };
  }

  return {
    row: {
      ...parsed.data,
      payee: parsed.data.payee ?? null,
      notes: parsed.data.notes ?? null,
      externalId: candidate.externalId,
      receiptStorageId: null,
      ...(fee > 0 && { fee }),
    },
    errors: [],
    ...stated,
  };
}

export function analyzeTransactionImport(
  text: string,
  mappingOverrides?: TransactionImportMapping,
  currency: string = DEFAULT_CURRENCY,
  dateOrder?: DateOrder,
): TransactionImportAnalysis {
  const { headers, rows } = parseCsv(text);
  const inferred = inferMappings(headers);
  const typeColumn = inferred.type ? headers.indexOf(inferred.type) : -1;
  // Banks use a "Type" column for their own words, such as CARD_PAYMENT.
  if (typeColumn >= 0 && !rows.some(({ values }) => isTransactionType(values[typeColumn] ?? ""))) {
    delete inferred.type;
  }
  const layout = findImportLayout(headers, rows.map(({ values }) => mapRow(headers, values, {}).source));
  const mappings = { ...inferred, ...(layout && layoutMappings(layout, headers)), ...mappingOverrides };
  const dateColumn = mappings.date ? headers.indexOf(mappings.date) : -1;
  const dates = readFileDates(
    rows.map(({ values }) => values[dateColumn] ?? ""),
    { chosen: dateOrder, fallback: layout ? "day" : likelyDateOrder(currency) },
  );
  const missingRequiredMappings = [
    ...(!mappings.date ? (["date"] as TransactionImportField[]) : []),
    ...(!mappings.amount && !mappings.debit && !mappings.credit
      ? (["amount"] as TransactionImportField[])
      : []),
  ];

  const previewRows: TransactionImportPreviewRow[] = [];
  const validRows: TransactionImportValidatedRow[] = [];

  for (const row of rows) {
    const mappedRow = mapRow(headers, row.values, mappings);
    const { row: validRow, errors, foreignCurrency = null, currencyStated = false } =
      validateMappedRow(headers, row.values, mappings, mappedRow, currency, dates, layout);
    const previewRow: TransactionImportPreviewRow = {
      lineNumber: row.lineNumber,
      source: mappedRow.source,
      mapped: mappedRow.mapped,
      normalized: validRow ?? null,
      valid: errors.length === 0,
      errors,
      foreignCurrency,
      currencyStated,
    };

    previewRows.push(previewRow);
    if (validRow) {
      validRows.push({
        lineNumber: row.lineNumber,
        ...validRow,
      });
    }
  }

  return {
    layout: layout?.name ?? null,
    dates: describeDates(dates, dates.ambiguous
      ? rows.map(({ lineNumber, values }) => [lineNumber, values[dateColumn] ?? ""])
      : []),
    headers,
    mappings,
    requiredFields: REQUIRED_FIELDS,
    previewRows,
    validRows,
    totalRows: rows.length,
    validRowCount: validRows.length,
    invalidRowCount: previewRows.length - validRows.length,
    missingRequiredMappings,
    ...summarizeCurrencies(previewRows),
  };
}

export function describeDates(dates: FileDates, rows: [lineNumber: number, raw: string][]): TransactionImportDates {
  const { order, ambiguous, mixed, example } = dates;
  return {
    order, ambiguous, mixed, example,
    swapped: Object.fromEntries(rows.flatMap(([lineNumber, raw]) => {
      const date = dates.other(raw);
      return date ? [[lineNumber, date]] : [];
    })),
  };
}

export function detectTransactionImportFormat(fileName: string, text: string): TransactionImportFormat {
  const extension = fileName.toLowerCase().split(".").pop();
  if (extension === "ofx" || extension === "qfx") return "ofx";
  if (extension === "qif") return "qif";
  if (extension === "xml" || /<\w*:?(?:BkToCstmrStmt|Document)\b/i.test(text)) return "camt053";
  return "csv";
}
