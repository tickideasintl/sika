import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

/** Payments that could go on an invoice. */
export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = request.nextUrl.searchParams;
    const payments = await invoicesService.listPayments(workspaceId, {
      direction: query.get("direction"),
      isCredit: query.get("isCredit") === "true",
      projectId: query.get("projectId") || null,
      projectCostId: query.get("projectCostId") || null,
      party: query.get("party") ?? "",
      search: query.get("search") ?? "",
    });
    return NextResponse.json({ payments });
  } catch (error) {
    return errorResponse(error, "Failed to fetch payments");
  }
}
