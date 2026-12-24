import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

/** Finds a payment already in Transactions that matches one about to be typed in. */
export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = request.nextUrl.searchParams;
    const payment = await projectsService.findSamePayment(workspaceId, {
      type: query.get("type"),
      amount: Number(query.get("amount")),
      date: query.get("date"),
    });
    return NextResponse.json({ payment });
  } catch (error) {
    return errorResponse(error, "Failed to look for the payment");
  }
}
