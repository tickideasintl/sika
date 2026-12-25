import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

/** Payments whose parts may be counted in the wrong place, for someone to check. */
export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    return NextResponse.json({ checks: await invoicesService.listChecks(workspaceId) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch payments to check");
  }
}

/** Count one where its invoice belongs, or leave it as it is. */
export async function POST(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    await invoicesService.answerCheck(workspaceId, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update the payment");
  }
}
