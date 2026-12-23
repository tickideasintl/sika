import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/api-errors";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { recordReserveFulfillment, StewardshipError } from "@/lib/db/stewardship-allocations";

export async function POST(request: NextRequest) {
  try {
    const { workspaceId, actorUserId } = await requireAuthWithWorkspace();
    const result = await recordReserveFulfillment(workspaceId, actorUserId, await request.json());
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof StewardshipError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return errorResponse(error, "Failed to record gift from reserve");
  }
}
