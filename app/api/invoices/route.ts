import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as invoicesService from "@/lib/db/invoices";

export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    return NextResponse.json(await invoicesService.list(workspaceId));
  } catch (error) {
    return errorResponse(error, "Failed to fetch invoices");
  }
}

export async function POST(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const id = await invoicesService.create(workspaceId, await request.json());
    return NextResponse.json({ id }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Failed to record invoice", "You have already recorded this invoice");
  }
}
