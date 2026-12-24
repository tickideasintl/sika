import { NextResponse } from "next/server";
import { fromMinorUnits } from "@sika/core/money";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as projectsService from "@/lib/db/projects";
import { vatPaymentResponse } from "@/lib/db/transactions";
import { getVatPosition } from "@/lib/db/vat";
import { projectProfit } from "@/lib/project-profit";
import type { ApiVatPosition } from "@/types";

export async function GET() {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const position = await getVatPosition(workspaceId);
    const projects = position ? (await projectsService.list(workspaceId)).map(projectProfit) : [];
    const vat: ApiVatPosition | null = position && {
      start_date: position.startDate,
      opening: position.opening,
      collected: position.collected,
      reclaimed: position.reclaimed,
      paid_to_hmrc: position.paidToHmrc,
      received_from_hmrc: position.receivedFromHmrc,
      owed: position.owed,
      unchecked_count: position.uncheckedCount,
      unchecked: position.unchecked.map(vatPaymentResponse),
      projects: projects.length > 0
        ? {
            to_receive: fromMinorUnits(projects.reduce((sum, project) => sum + project.due.vat, 0)),
            to_reclaim: fromMinorUnits(projects.reduce((sum, project) => sum + project.cost.left.vat, 0)),
          }
        : null,
      can_turn_off: position.canTurnOff,
    };
    return NextResponse.json({ vat });
  } catch (error) {
    return errorResponse(error, "Failed to work out VAT");
  }
}
