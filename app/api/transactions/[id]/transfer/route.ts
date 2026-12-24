import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { changeToTransfer, getTransferOptions, TransferMatchError } from "@/lib/db/transfer-matching";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    return NextResponse.json(
      await getTransferOptions(workspaceId, id, request.nextUrl.searchParams.get("accountId")),
    );
  } catch (error) {
    return errorResponse(error, "Failed to look for the other side of the transfer");
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const transfer = await changeToTransfer(workspaceId, id, await request.json());
    return NextResponse.json({ id: transfer.id }, { status: 201 });
  } catch (error) {
    if (error instanceof TransferMatchError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return errorResponse(error, "Failed to change the transaction to a transfer");
  }
}
