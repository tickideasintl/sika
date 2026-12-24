import { NextRequest, NextResponse } from "next/server";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as txService from "@/lib/db/transactions";
import { getImportCurrency, WorkspaceCurrencyError } from "@/lib/db/workspace-currency";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  analyzeTransactionImport,
  detectTransactionImportFormat,
  foreignCurrencyMessage,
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
    const mapping: TransactionImportMapping = {
      date: getMappingValue(formData, "date"),
      amount: getMappingValue(formData, "amount"),
      debit: getMappingValue(formData, "debit"),
      credit: getMappingValue(formData, "credit"),
      type: getMappingValue(formData, "type"),
      category: getMappingValue(formData, "category"),
      payee: getMappingValue(formData, "payee"),
      notes: getMappingValue(formData, "notes"),
      tags: getMappingValue(formData, "tags"),
      externalId: getMappingValue(formData, "externalId"),
    };

    const analysis = format === "csv"
      ? analyzeTransactionImport(text, mapping, currency)
      : analyzeStructuredTransactionImport(text, format, currency);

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
        analysis.validRows,
      );
      return NextResponse.json({
        ready: review.ready,
        matched: review.matchedLineNumbers?.length ?? 0,
        matched_rows: review.matchedLineNumbers ?? [],
        duplicates: review.duplicateLineNumbers.length,
        duplicate_rows: review.duplicateLineNumbers,
        invalid: analysis.invalidRowCount,
        total_rows: analysis.totalRows,
      });
    }

    const result = await txService.importRows(
      workspaceId,
      accountId,
      analysis.validRows,
      currency,
    );
    return NextResponse.json({
      imported: result.importedIds.length,
      matched: result.matchedLineNumbers?.length ?? 0,
      matched_rows: result.matchedLineNumbers ?? [],
      duplicates: result.duplicateLineNumbers.length,
      duplicate_rows: result.duplicateLineNumbers,
      skipped: analysis.invalidRowCount,
      total_rows: analysis.totalRows,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof WorkspaceCurrencyError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to import transactions" },
      { status: 500 },
    );
  }
}
