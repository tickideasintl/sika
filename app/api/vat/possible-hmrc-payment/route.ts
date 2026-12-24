import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { vatPaymentResponse } from "@/lib/db/transactions";
import { findPossibleHmrcPayment } from "@/lib/db/vat";

/** Finds a payment a bank import may already have brought in, so it is not added twice. */
export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = request.nextUrl.searchParams;
    const row = await findPossibleHmrcPayment(workspaceId, {
      type: query.get("type"),
      amount: Number(query.get("amount")),
      date: query.get("date"),
    });
    return NextResponse.json({ payment: row && vatPaymentResponse(row) });
  } catch (error) {
    return errorResponse(error, "Failed to look for the payment");
  }
}
