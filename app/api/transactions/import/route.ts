import { NextRequest, NextResponse } from "next/server";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as txService from "@/lib/db/transactions";
import { TransferMatchError } from "@/lib/db/transfer-matching";
import { importAnswersSchema } from "@/lib/db/validation";
import { getImportCurrency, WorkspaceCurrencyError } from "@/lib/db/workspace-currency";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  analyzeTransactionImport,
  detectTransactionImportFormat,
  foreignCurrencyMessage,
  TRANSACTION_IMPORT_FIELDS,
  type TransactionImportField,
  type TransactionImportMapping,
  UNMAPPED_IMPORT_COLUMN,
} from "@/lib/transaction-import";
import { analyzeStructuredTransactionImport } from "@/lib/structured-transaction-import";

function getMappingValue(formData: FormData, field: TransactionImportField) {
  const value = formData.get(`mapping:${field}`);
  if (value === UNMAPPED_IMPORT_COLUMN) return null;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getAnswers(formData: FormData) {
  const value = formData.get("answers");
  if (typeof value !== "string") return {};
  const parsed = importAnswersSchema.safeParse(JSON.parse(value));
  if (!parsed.success) throw new TransferMatchError("Those answers could not be read. Check the file again.");
  return parsed.data;
}

export async function POST(request: NextRequest) {
  try {
    const rateKey = `${request.headers.get("x-forwarded-for") ?? "local"}:transactions:import`;
    const rateLimit = checkRateLimit(rateKey, { limit: 10, windowMs: 60_000 });
    if (!rateLimit.success) {
      return NextResponse.json(
        { error: "Too many import attempts. Please try again shortly." },
        { status: 429 },
      );
    }

    const { workspaceId } = await requireAuthWithWorkspace();
    const formData = await request.formData();
    const file = formData.get("file");
    const accountIdValue = formData.get("accountId");
    const accountId =
      typeof accountIdValue === "string" && accountIdValue.trim()
        ? accountIdValue.trim()
        : null;
    const action = formData.get("action") === "preview" ? "preview" : "commit";

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "No transaction file provided" }, { status: 400 });
    }

    const reviewedCurrency = formData.get("currency");
    const currency = await getImportCurrency(
      workspaceId,
      accountId,
      typeof reviewedCurrency === "string" ? reviewedCurrency : null,
    );

    const text = await file.text();
    const format = detectTransactionImportFormat(file.name, text);
    const mapping: TransactionImportMapping = Object.fromEntries(
      TRANSACTION_IMPORT_FIELDS.map((field) => [field, getMappingValue(formData, field)]),
    );
    const orderValue = formData.get("dateOrder");
    const dateOrder = orderValue === "day" || orderValue === "month" ? orderValue : undefined;

    const analysis = format === "csv"
      ? analyzeTransactionImport(text, mapping, currency, dateOrder)
      : analyzeStructuredTransactionImport(text, format, currency, dateOrder);
    if (analysis.dates.ambiguous && !dateOrder) {
      return NextResponse.json(
        { error: "The dates in this file could be read day first or month first. Reload the page and choose which." },
        { status: 409 },
      );
    }
    const rows = analysis.validRows.map((row) => ({
      ...row,
      swappedDate: analysis.dates.swapped[row.lineNumber],
    }));

    if (analysis.missingRequiredMappings.length > 0) {
      return NextResponse.json(
        { error: `Missing required column mappings: ${analysis.missingRequiredMappings.join(", ")}` },
        { status: 400 },
      );
    }

    if (analysis.validRows.length === 0) {
      return NextResponse.json(
        {
          error: foreignCurrencyMessage(analysis, currency) ?? "No valid rows found to import",
          invalid_rows: analysis.previewRows.filter((row) => !row.valid).slice(0, 10),
        },
        { status: 400 },
      );
    }

    if (action === "preview") {
      const review = await txService.reviewImport(
        workspaceId,
        accountId,
        rows,
      );
      return NextResponse.json({
        ready: review.ready,
        matched: review.matchedLineNumbers?.length ?? 0,
        matched_rows: review.matchedLineNumbers ?? [],
        duplicates: review.duplicateLineNumbers.length,
        duplicate_rows: review.duplicateLineNumbers,
        questions: review.questions ?? [],
        refunds: review.refunds ?? [],
        invalid: analysis.invalidRowCount,
        total_rows: analysis.totalRows,
      });
    }

    const result = await txService.importRows(
      workspaceId,
      accountId,
      rows,
      currency,
      getAnswers(formData),
    );
    return NextResponse.json({
      imported: result.importedIds.length,
      matched: result.matchedLineNumbers?.length ?? 0,
      matched_rows: result.matchedLineNumbers ?? [],
      duplicates: result.duplicateLineNumbers.length,
      duplicate_rows: result.duplicateLineNumbers,
      transfers: result.transferLineNumbers?.length ?? 0,
      linked: result.linkedLineNumbers?.length ?? 0,
      skipped: analysis.invalidRowCount,
      total_rows: analysis.totalRows,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof WorkspaceCurrencyError || error instanceof TransferMatchError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to import transactions" },
      { status: 500 },
    );
  }
}
