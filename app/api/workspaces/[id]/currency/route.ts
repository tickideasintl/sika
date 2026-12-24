import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth-server";
import { correctCurrencyLabel, getCurrencyStatus, WorkspaceCurrencyError } from "@/lib/db/workspace-currency";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    return NextResponse.json(await getCurrencyStatus(userId, id));
  } catch (error) {
    return errorResponse(error, "Failed to read the workspace currency");
  }
}

/** Corrects a wrongly chosen currency. Labels change; amounts do not. */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    const body = await request.json();
    const row = await correctCurrencyLabel(userId, id, { currency: body.currency });
    return NextResponse.json({ currency: row.currency });
  } catch (error) {
    if (error instanceof WorkspaceCurrencyError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return errorResponse(error, "Failed to correct the currency label");
  }
}
