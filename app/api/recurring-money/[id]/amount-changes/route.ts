import { NextRequest, NextResponse } from "next/server";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { errorResponse } from "@/lib/api-errors";
import * as recurringMoneyService from "@/lib/db/recurring-outgoings";

type RouteParams = { params: Promise<{ id: string }> };

function serializeChange(
  row: Awaited<ReturnType<typeof recurringMoneyService.listAmountChanges>>[number],
) {
  return {
    id: row.id,
    amount: row.amount,
    effective_from: row.effectiveFrom,
    note: row.note,
    created_at: row.createdAt.toISOString(),
  };
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;
    const rows = await recurringMoneyService.listAmountChanges(workspaceId, id);
    return NextResponse.json({ items: rows.map(serializeChange) });
  } catch (error) {
    return errorResponse(error, "Failed to fetch amount changes");
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const body = await request.json();
    const effectiveFrom = Object.hasOwn(body, "effectiveFrom")
      ? body.effectiveFrom
      : body.effective_from;
    const result = await recurringMoneyService.recordAmountChange(workspaceId, id, {
      amount: body.amount,
      effectiveFrom,
      note: body.note ?? null,
    });
    return NextResponse.json(
      {
        change: serializeChange(result.change),
        amount_changes: result.amountChanges.map(serializeChange),
        effective_amount: result.effectiveAmount,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof recurringMoneyService.RecurringMoneyShapeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return errorResponse(error, "Failed to record amount change");
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const changeId =
      request.nextUrl.searchParams.get("changeId") ??
      request.nextUrl.searchParams.get("change_id");
    if (!changeId) {
      return NextResponse.json({ error: "changeId query parameter is required" }, { status: 400 });
    }
    const result = await recurringMoneyService.deleteAmountChange(workspaceId, id, changeId);
    return NextResponse.json({
      amount_changes: result.amountChanges.map(serializeChange),
      effective_amount: result.effectiveAmount,
    });
  } catch (error) {
    return errorResponse(error, "Failed to delete amount change");
  }
}
