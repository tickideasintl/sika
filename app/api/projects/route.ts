import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const projects = await projectsService.list(workspaceId);
    return NextResponse.json({ projects: projects.map(projectsService.summarise) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch projects");
  }
}

export async function POST(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const id = await projectsService.create(workspaceId, await request.json());
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Failed to create project", "You already have a project with this name");
  }
}
