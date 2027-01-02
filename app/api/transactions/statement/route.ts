import type { NextRequest } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { getYearEndMonth } from "@/lib/db/workspaces";
import { getTransactionStatement } from "@/lib/db/transaction-statement";
import { statementCsv, statementFilename, statementHtml, statementRange } from "@/lib/transaction-statement";

export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const params = request.nextUrl.searchParams;
    const period = params.get("period");
    const format = params.get("format");
    if (period !== "week" && period !== "month" && period !== "quarter" && period !== "year") {
      return Response.json({ error: "Choose a week, month, quarter or year." }, { status: 400 });
    }
    if (format !== "csv" && format !== "html") {
      return Response.json({ error: "Choose CSV or printable HTML." }, { status: 400 });
    }
    const yearEndMonth = period === "year" ? await getYearEndMonth(workspaceId) : undefined;
    const range = statementRange(period, params.get("date") ?? "", yearEndMonth);
    if (!range) {
      return Response.json({ error: "Choose a valid date in the statement period." }, { status: 400 });
    }

    const statement = await getTransactionStatement(workspaceId, range);
    return new Response(
      format === "csv" ? statementCsv(statement) : statementHtml(statement, range),
      {
        headers: {
          "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "text/html; charset=utf-8",
          "Content-Disposition": `attachment; filename="${statementFilename(period, range, format)}"`,
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (error) {
    return errorResponse(error, "Failed to download statement");
  }
}
