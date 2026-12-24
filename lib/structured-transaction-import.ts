import { XMLParser } from "fast-xml-parser";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { transactionCreateSchema } from "@/lib/db/validation";
import { checkCurrencies, readFileAmount, UnreadableAmountError } from "@/lib/file-currency";
import { likelyDateOrder, readFileDates, type DateOrder, type FileDates } from "@/lib/file-dates";
import {
  describeDates,
  summarizeCurrencies,
  type TransactionImportAnalysis,
  type TransactionImportPreviewRow,
  type TransactionImportValidatedRow,
} from "@/lib/transaction-import";

export type StructuredTransactionImportFormat = "ofx" | "qif" | "camt053";

interface Candidate {
  lineNumber: number;
  /** As the file writes it; the sign gives the type when the format has no direction of its own. */
  amount: string;
  currency: string | null;
  date: string;
  type?: "expense" | "income";
  payee: string | null;
  notes: string | null;
  externalId: string | null;
  source: Record<string, string>;
  /** Why the date could not be read. */
  dateProblem?: string;
}

/** OFX and CAMT.053 fix the order of a date, so there is nothing to ask. */
const DEFINED_DATES: FileDates = readFileDates([], { fallback: "day" });

function validateCandidates(
  candidates: Candidate[],
  currency: string,
  { definedPoint = false, dates = describeDates(DEFINED_DATES, []) } = {},
): TransactionImportAnalysis {
  const previewRows: TransactionImportPreviewRow[] = candidates.map((candidate) => {
    let signedAmount = 0;
    let currencies: string[] = [];
    let unreadable: string | null = null;
    try {
      ({ value: signedAmount, currencies } = readFileAmount(candidate.amount, { definedPoint }));
    } catch (error) {
      if (!(error instanceof UnreadableAmountError)) throw error;
      unreadable = error.message;
    }
    const check = checkCurrencies([candidate.currency, ...currencies], currency);
    const refused = check.foreign ? `In ${check.foreign}, not ${currency}` : unreadable ?? candidate.dateProblem;
    if (refused) {
      return {
        lineNumber: candidate.lineNumber,
        source: candidate.source,
        mapped: { date: candidate.date },
        normalized: null,
        valid: false,
        errors: [refused],
        foreignCurrency: check.foreign,
        currencyStated: check.stated,
      };
    }
    const parsed = transactionCreateSchema.safeParse({
      amount: Math.abs(signedAmount),
      date: candidate.date,
      type: candidate.type ?? (signedAmount < 0 ? "expense" : "income"),
      category: "Uncategorized",
      payee: candidate.payee,
      notes: candidate.notes,
      tags: [],
      receiptStorageId: null,
    });
    const normalized: Omit<TransactionImportValidatedRow, "lineNumber"> | null = parsed.success
      ? {
          ...parsed.data,
          payee: parsed.data.payee ?? null,
          notes: parsed.data.notes ?? null,
          externalId: candidate.externalId,
          receiptStorageId: null,
        }
      : null;
    return {
      lineNumber: candidate.lineNumber,
      source: candidate.source,
      mapped: {},
      normalized,
      valid: parsed.success,
      errors: parsed.success ? [] : parsed.error.issues.map((issue) => issue.message),
      foreignCurrency: null,
      currencyStated: check.stated,
    };
  });
  const validRows = previewRows.flatMap((row) =>
    row.normalized ? [{ lineNumber: row.lineNumber, ...row.normalized }] : [],
  );
  return {
    layout: null,
    dates,
    headers: [],
    mappings: {},
    requiredFields: [],
    previewRows,
    validRows,
    totalRows: candidates.length,
    validRowCount: validRows.length,
    invalidRowCount: previewRows.length - validRows.length,
    missingRequiredMappings: [],
    ...summarizeCurrencies(previewRows),
  };
}

function dateOnly(value: string) {
  const digits = value.trim().match(/^(\d{4})(\d{2})(\d{2})/);
  if (digits) return `${digits[1]}-${digits[2]}-${digits[3]}`;
  const iso = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return iso?.[1] ?? value.trim();
}

function decodeEntities(value: string) {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    quot: '"',
  };
  return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code: string) => {
    if (code.startsWith("#x")) return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
    return named[code.toLowerCase()] ?? entity;
  });
}

function tagValue(block: string, tag: string) {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*([^<\\r\\n]*)`, "i"));
  return decodeEntities(match?.[1]?.trim() ?? "");
}

/**
 * The currency each transaction amount is in. CURDEF covers one statement, and a
 * transaction's own CURRENCY replaces it. ORIGCURRENCY does not: it records what
 * an amount already converted to CURDEF was converted from.
 */
function ofxStatementCurrencies(text: string) {
  const starts = [...text.matchAll(/<(?:CC|INV)?STMTRS\b/gi)].map((match) => match.index);
  return (starts.length ? starts : [0]).map((start, index) => ({
    start,
    currency: tagValue(text.slice(start, starts[index + 1]), "CURDEF") || null,
  }));
}

export function analyzeOfxImport(text: string, currency: string = DEFAULT_CURRENCY) {
  const blocks = [...text.matchAll(/<STMTTRN(?:\s[^>]*)?>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN|<\/BANKTRANLIST))/gi)];
  if (blocks.length === 0) throw new Error("No transactions found in OFX/QFX file");
  const statements = ofxStatementCurrencies(text);
  return validateCandidates(
    blocks.map((match, index) => {
      const block = match[1];
      const own = /<CURRENCY>([\s\S]*)/i.exec(block)?.[1] ?? "";
      const payee = tagValue(block, "NAME") || tagValue(block, "PAYEE");
      const notes = tagValue(block, "MEMO");
      return {
        lineNumber: index + 1,
        amount: tagValue(block, "TRNAMT"),
        currency: tagValue(own, "CURSYM")
          || statements.findLast(({ start }) => start <= match.index)?.currency
          || null,
        date: dateOnly(tagValue(block, "DTPOSTED")),
        payee: payee || null,
        notes: notes || null,
        externalId: tagValue(block, "FITID") || null,
        source: { format: "OFX/QFX", payee, notes },
      };
    }),
    currency,
    { definedPoint: true },
  );
}

export function analyzeQifImport(text: string, currency: string = DEFAULT_CURRENCY, dateOrder?: DateOrder) {
  const records = text
    .split(/^\^\s*$/m)
    .map((record) =>
      record
        .split(/\r?\n/)
        .filter((line) => !line.startsWith("!"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
  if (records.length === 0) throw new Error("No transactions found in QIF file");
  const field = (record: string, prefix: string) =>
    record.split(/\r?\n/).find((line) => line.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
  const rawDates = records.map((record) => field(record, "D"));
  const dates = readFileDates(rawDates, { chosen: dateOrder, fallback: likelyDateOrder(currency) });
  return validateCandidates(
    records.map((record, index) => {
      const payee = field(record, "P");
      const notes = field(record, "M");
      return {
        lineNumber: index + 1,
        amount: field(record, "T"),
        currency: null,
        date: dates.read(rawDates[index]) ?? rawDates[index],
        ...(!dates.read(rawDates[index]) && { dateProblem: dates.problem(rawDates[index]) }),
        payee: payee || null,
        notes: notes || null,
        externalId: field(record, "N") || null,
        source: { format: "QIF", payee, notes },
      };
    }),
    currency,
    // Sika used to read every QIF date month first, so earlier imports may hold swapped dates.
    { dates: describeDates(dates, rawDates.map((raw, index) => [index + 1, raw])) },
  );
}

function array(value: unknown): Record<string, unknown>[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
  );
}

function object(value: unknown) {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(" · ");
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (value === undefined || value === null) return "";
  const row = object(value);
  return text(row["#text"]);
}

function nested(row: Record<string, unknown>, ...path: string[]) {
  let value: unknown = row;
  for (const key of path) value = object(value)[key];
  return value;
}

export function analyzeCamt053Import(xml: string, currency: string = DEFAULT_CURRENCY) {
  const parsed = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false }).parse(xml);
  const statements = array(nested(object(parsed), "Document", "BkToCstmrStmt", "Stmt"));
  const entries = statements.flatMap((statement) =>
    array(statement.Ntry).map((entry) => ({ entry, accountCurrency: text(nested(statement, "Acct", "Ccy")) })));
  if (entries.length === 0) throw new Error("No transactions found in CAMT.053 file");
  return validateCandidates(
    entries.map(({ entry, accountCurrency }, index) => {
      const direction = text(entry.CdtDbtInd);
      const details = object(array(nested(entry, "NtryDtls", "TxDtls"))[0]);
      const payee = direction === "DBIT"
        ? text(nested(details, "RltdPties", "Cdtr", "Nm"))
        : text(nested(details, "RltdPties", "Dbtr", "Nm"));
      const notes = text(entry.AddtlNtryInf) || text(nested(details, "RmtInf", "Ustrd"));
      const externalId =
        text(entry.AcctSvcrRef) ||
        text(entry.NtryRef) ||
        text(nested(details, "Refs", "AcctSvcrRef")) ||
        text(nested(details, "Refs", "EndToEndId")) ||
        text(nested(details, "Refs", "TxId"));
      const date = text(nested(entry, "BookgDt", "Dt")) || text(nested(entry, "BookgDt", "DtTm"));
      return {
        lineNumber: index + 1,
        amount: text(entry.Amt),
        currency: text(object(entry.Amt)["@_Ccy"]) || accountCurrency || null,
        date: dateOnly(date),
        type: direction === "DBIT" ? "expense" as const : "income" as const,
        payee: payee || null,
        notes: notes || null,
        externalId: externalId || null,
        source: { format: "CAMT.053", payee, notes },
      };
    }),
    currency,
    { definedPoint: true },
  );
}

export function analyzeStructuredTransactionImport(
  textContent: string,
  format: StructuredTransactionImportFormat,
  currency: string,
  dateOrder?: DateOrder,
) {
  if (format === "ofx") return analyzeOfxImport(textContent, currency);
  if (format === "qif") return analyzeQifImport(textContent, currency, dateOrder);
  return analyzeCamt053Import(textContent, currency);
}
