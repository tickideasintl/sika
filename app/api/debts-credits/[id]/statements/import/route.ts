import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { getById } from "@/lib/db/debts-credits";
import { getImportCurrency } from "@/lib/db/workspace-currency";
import { DebtStatementUploadError, MAX_STATEMENT_FILE_SIZE, previewDebtStatementFile } from "@/lib/debt-statement-upload";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId, actorUserId } = await requireAuthWithWorkspace();
    const rateLimit = checkRateLimit(`${actorUserId}:debt-statement-import`, { limit: 10, windowMs: 60_000 });
    if (!rateLimit.success) {
      return NextResponse.json({ error: "Too many import attempts. Please try again shortly." }, { status: 429 });
    }
    const { id } = await params;
    await getById(workspaceId, id);

    if (Number(request.headers.get("content-length")) > MAX_STATEMENT_FILE_SIZE + 64 * 1024) {
      throw new DebtStatementUploadError("Upload a statement no larger than 5 MB.", 413);
    }
    const data = await request.formData().catch(() => {
      throw new DebtStatementUploadError("Choose a statement file to import.");
    });
    const preview = await previewDebtStatementFile(data.get("file"), await getImportCurrency(workspaceId, null));
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DebtStatementUploadError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return errorResponse(error, "Failed to preview statement");
  }
}
