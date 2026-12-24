import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { localDateString } from "@/lib/civil-date";
import {
  applyChristianStewardshipPreset, createPlanVersion, getAllocationOverview, previewIncomeAllocations,
} from "@/lib/db/stewardship-allocations";
import { getPeriodMonthFromDate } from "@/lib/outgoings-date";
import { month } from "@/lib/recurring-money-occurrences";
import { CHRISTIAN_STEWARDSHIP_PRESET } from "@/lib/stewardship-allocations";

export async function GET() {
  try {
    const { workspaceId, role } = await requireAuthWithWorkspace("viewer");
    const today = localDateString();
    const overview = await getAllocationOverview(workspaceId, today);
    const recurring = overview.versions.length ? (await month(workspaceId, getPeriodMonthFromDate(today))).occurrences : [];
    const recurringPreviews = recurring.flatMap((row) => {
      if (row.type !== "income" || row.outstandingAmount <= 0) return [];
      const preview = previewIncomeAllocations({
        amount: row.outstandingAmount.toFixed(2),
        grossIncomeAmount: null,
        vatAmount: null,
        vatSettlement: false,
        category: row.category ?? "Uncategorized",
        date: row.dueDate,
        status: "pending",
        type: row.type,
        tags: [],
      }, overview.versions);
      return preview ? [{ id: row.id, date: row.dueDate, name: row.name, preview }] : [];
    });
    return NextResponse.json({
      ...overview, recurringPreviews, preset: CHRISTIAN_STEWARDSHIP_PRESET, canEdit: role !== "viewer",
    });
  } catch (error) {
    return errorResponse(error, "Failed to fetch stewardship allocations");
  }
}

const presetRequest = z.object({ effectiveDate: z.iso.date() });

export async function POST(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const body = await request.json();
    const version = body?.applyPreset === true
      ? await applyChristianStewardshipPreset(workspaceId, presetRequest.parse(body).effectiveDate)
      : await createPlanVersion(workspaceId, body);
    return NextResponse.json({ version }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Failed to publish stewardship plan");
  }
}
