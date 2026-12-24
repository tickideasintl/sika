import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { foreignPaymentResponse } from "@/lib/db/transactions";
import { getVatPosition, vatResponse } from "@/lib/db/vat";
import type { ApiVatPosition } from "@/types";

export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const position = await getVatPosition(workspaceId);
    const vat: ApiVatPosition | null = position && {
      start_date: position.startDate,
      opening: position.opening,
      collected: position.collected,
      reclaimed: position.reclaimed,
      paid_to_hmrc: position.paidToHmrc,
      received_from_hmrc: position.receivedFromHmrc,
      owed: position.owed,
      unchecked_count: position.uncheckedCount,
      unchecked: position.unchecked.map((row) => ({
        id: row.id,
        amount: Number(row.amount),
        ...foreignPaymentResponse(row),
        ...vatResponse(row),
        date: row.date,
        type: row.type,
        category: row.category,
        payee: row.payee,
        client_id: row.clientId,
      })),
      can_turn_off: position.canTurnOff,
    };
    return NextResponse.json({ vat });
  } catch (error) {
    return errorResponse(error, "Failed to work out VAT");
  }
}
