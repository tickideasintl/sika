import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuth } from "@/lib/auth-server";
import { updateVatSettings } from "@/lib/db/vat";

/** Owner only: turn VAT on, change where it counts from, or turn it off with a null start date. */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    const body = await request.json();
    const row = await updateVatSettings(userId, id, {
      startDate: body.startDate,
      openingBalance: body.openingBalance,
    });
    return NextResponse.json({
      vat_start_date: row.vatStartDate,
      vat_opening_balance: Number(row.vatOpeningBalance),
    });
  } catch (error) {
    return errorResponse(error, "Failed to save the VAT settings");
  }
}
