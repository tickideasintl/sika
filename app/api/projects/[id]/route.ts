import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    const [project, defaults] = await Promise.all([
      projectsService.get(workspaceId, id),
      projectsService.formDefaults(workspaceId),
    ]);
    return NextResponse.json({ project, defaults });
  } catch (error) {
    return errorResponse(error, "Failed to fetch project");
  }
}

export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    await projectsService.update(workspaceId, id, await request.json());
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update project", "You already have a project with this name");
  }
}

export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    await projectsService.remove(workspaceId, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to delete project");
  }
}
