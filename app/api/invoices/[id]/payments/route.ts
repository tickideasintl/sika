import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

/** Match payments to an invoice, each up to what is left of both. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    await invoicesService.match(workspaceId, id, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to match the payment");
  }
}
