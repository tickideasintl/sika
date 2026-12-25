import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

type Context = { params: Promise<{ id: string; transactionId: string }> };

/** Change how much of a payment goes towards an invoice. */
export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, transactionId } = await params;
    await invoicesService.changeMatch(workspaceId, id, transactionId, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to change the amount");
  }
}

/** Take a payment off an invoice. The payment itself stays. */
export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, transactionId } = await params;
    await invoicesService.unmatch(workspaceId, id, transactionId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to take the payment off");
  }
}
