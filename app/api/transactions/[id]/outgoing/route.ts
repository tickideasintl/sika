import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as recurringMoneyService from "@/lib/db/recurring-outgoings";

/** The outgoing a payment is for, which then decides what a client is billed for it. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    return NextResponse.json({ outgoing: await recurringMoneyService.findForPayment(workspaceId, id) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch the payment's outgoing");
  }
}
