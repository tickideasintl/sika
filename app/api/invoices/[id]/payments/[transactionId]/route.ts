import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

/** Take a payment off an invoice. The payment itself stays. */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; transactionId: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, transactionId } = await params;
    await invoicesService.unmatch(workspaceId, id, transactionId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to take the payment off");
  }
}
