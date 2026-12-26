import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { describeRefund } from "@/lib/db/refund-suggestions";

export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const { suggestion, setAside } = await describeRefund(workspaceId, { ...query, amount: Number(query.amount) });
    return NextResponse.json({ suggestion, set_aside: setAside });
  } catch (error) {
    return errorResponse(error, "Failed to look for what this refunds");
  }
}
