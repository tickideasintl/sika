import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    await invoicesService.update(workspaceId, id, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update invoice", "You have already recorded this invoice");
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    await invoicesService.remove(workspaceId, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to delete invoice");
  }
}
