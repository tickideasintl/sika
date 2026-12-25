import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";
import { listParts } from "@/lib/db/payment-parts";

/** The invoices a payment is on, and what each part of it is for. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    const [invoices, parts] = await Promise.all([invoicesService.listForPayment(workspaceId, id), listParts(workspaceId, id)]);
    return NextResponse.json({ invoices, parts });
  } catch (error) {
    return errorResponse(error, "Failed to fetch the payment's invoices");
  }
}
