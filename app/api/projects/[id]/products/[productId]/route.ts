import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

type Context = { params: Promise<{ id: string; productId: string }> };

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, productId } = await params;
    await projectsService.updateProduct(workspaceId, id, productId, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update product");
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, productId } = await params;
    await projectsService.removeProduct(workspaceId, id, productId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to remove product");
  }
}
