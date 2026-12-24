import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

/** Payments that are not on a project yet. */
export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = request.nextUrl.searchParams;
    const payments = await projectsService.listAttachable(workspaceId, {
      type: query.get("type"),
      search: query.get("search") ?? "",
    });
    return NextResponse.json({ payments });
  } catch (error) {
    return errorResponse(error, "Failed to fetch payments");
  }
}
