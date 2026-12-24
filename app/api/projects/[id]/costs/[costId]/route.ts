import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

type Context = { params: Promise<{ id: string; costId: string }> };

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, costId } = await params;
    await projectsService.updateCost(workspaceId, id, costId, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update cost");
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id, costId } = await params;
    await projectsService.removeCost(workspaceId, id, costId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to remove cost");
  }
}
