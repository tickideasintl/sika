import { DEFAULT_CURRENCY } from "@/lib/currency";
import { transactionCreateSchema } from "@/lib/db/validation";
import { checkCurrencies, currencyInHeading, namesOneCurrency, readFileAmount, UnreadableAmountError, type FileAmount } from "@/lib/file-currency";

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
  | "externalId";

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
}

export interface TransactionImportAnalysis {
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

const CURRENCY_COLUMNS = ["currency", "ccy", "account currency", "statement currency"];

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

  return mappings;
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
  { source, mapped }: ReturnType<typeof mapRow>,
  currency: string,
): MappedRowResult {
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

  let type: "expense" | "giving" | "income" = inferredType;
  if (mapped.type?.trim()) {
    try {
      type = normalizeType(mapped.type);
    } catch (error) {
      return { errors: [error instanceof Error ? error.message : "Invalid type"], ...stated };
    }
  }

  const candidate = {
    amount,
    date: mapped.date?.trim() ?? "",
    type,
    category: mapped.category?.trim() || "Uncategorized",
    payee: mapped.payee?.trim() || null,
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
    },
    errors: [],
    ...stated,
  };
}

export function analyzeTransactionImport(
  text: string,
  mappingOverrides?: TransactionImportMapping,
  currency: string = DEFAULT_CURRENCY,
): TransactionImportAnalysis {
  const { headers, rows } = parseCsv(text);
  const mappings = { ...inferMappings(headers), ...mappingOverrides };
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
      validateMappedRow(headers, row.values, mappings, mappedRow, currency);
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

export function detectTransactionImportFormat(fileName: string, text: string): TransactionImportFormat {
  const extension = fileName.toLowerCase().split(".").pop();
  if (extension === "ofx" || extension === "qfx") return "ofx";
  if (extension === "qif") return "qif";
  if (extension === "xml" || /<\w*:?(?:BkToCstmrStmt|Document)\b/i.test(text)) return "camt053";
  return "csv";
}
