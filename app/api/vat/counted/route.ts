import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { listCounted } from "@/lib/db/vat-by-quarter";

/** What counts towards VAT between two days. */
export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = request.nextUrl.searchParams;
    return NextResponse.json(await listCounted(workspaceId, { from: query.get("from"), to: query.get("to") }));
  } catch (error) {
    return errorResponse(error, "Failed to list what counts");
  }
}
