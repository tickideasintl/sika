import { NextRequest, NextResponse } from "next/server";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as clientsService from "@/lib/db/clients";
import { errorResponse } from "@/lib/api-errors";
import {
  buildStatementFilename,
  renderClientStatementPdf,
} from "@/lib/client-statement";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseOptionalDateParam(value: string | null, label: string): string | null {
  if (!value) return null;
  if (!ISO_DATE_RE.test(value)) {
    throw new Error(`Invalid ${label} date: expected YYYY-MM-DD`);
  }
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    throw new Error(`Invalid ${label} calendar date`);
  }
  return value;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;

    let from: string | null = null;
    let to: string | null = null;
    try {
      from = parseOptionalDateParam(request.nextUrl.searchParams.get("from"), "from");
      to = parseOptionalDateParam(request.nextUrl.searchParams.get("to"), "to");
      if (from && to && from > to) {
        return NextResponse.json(
          { error: "'from' date cannot be after 'to' date" },
          { status: 400 },
        );
      }
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid date range" },
        { status: 400 },
      );
    }

    const statement = await clientsService.getStatementData(workspaceId, id, { from, to });
    const pdfBytes = await renderClientStatementPdf(statement);
    const filename = buildStatementFilename(statement.client.name, statement.generatedAt);

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error, "Failed to generate statement PDF");
  }
}
