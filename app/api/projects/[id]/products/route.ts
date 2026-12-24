import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const productId = await projectsService.addProduct(workspaceId, id, await request.json());
    return NextResponse.json({ id: productId }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Failed to add product");
  }
}
