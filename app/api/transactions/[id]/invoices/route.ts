import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

/** The invoices a payment is on. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    return NextResponse.json({ invoices: await invoicesService.listForPayment(workspaceId, id) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch the payment's invoices");
  }
}
