import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { formatUtcDate } from "@/lib/db/helpers";
import { getVatByQuarter } from "@/lib/db/vat-by-quarter";

/** Pass the reader's own date as `today`, which decides how far the quarters run. */
export async function GET(request?: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const today = request?.nextUrl.searchParams.get("today") ?? formatUtcDate(new Date());
    return NextResponse.json({ vat: await getVatByQuarter(workspaceId, today) });
  } catch (error) {
    return errorResponse(error, "Failed to work out VAT");
  }
}
