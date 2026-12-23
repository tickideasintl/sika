import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as statementsService from "@/lib/db/debt-statements";
import { errorResponse } from "@/lib/api-errors";
import { NextRequest, NextResponse } from "next/server";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;

    const payments = await statementsService.listPayments(workspaceId, id);

    return NextResponse.json({
      payments: payments.map((row) => ({
        id: row.id,
        debt_id: row.debtId,
        amount: row.amount,
        paid_at: row.paidAt,
        statement_id: row.statementId,
        notes: row.notes,
        created_at: row.createdAt,
      })),
    });
  } catch (error) {
    return errorResponse(error, "Failed to fetch payments");
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const body = await request.json();

    if (body.statementId != null) {
      const payment = await statementsService.recordStatementPayment(workspaceId, id, body.statementId);
      return NextResponse.json({ id: payment?.id ?? null });
    }

    const payment = await statementsService.createPayment(workspaceId, id, {
      amount: body.amount,
      paidAt: body.paidAt ?? body.paid_at,
      notes: body.notes,
    });

    return NextResponse.json({ id: payment.id });
  } catch (error) {
    return errorResponse(error, "Failed to record payment");
  }
}
