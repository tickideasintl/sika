import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { lastOriginalCurrency } from "@/lib/db/transactions";

export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    return NextResponse.json({ currency: await lastOriginalCurrency(workspaceId) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch the last currency used");
  }
}
