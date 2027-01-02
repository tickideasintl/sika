import { localDateString } from "@/lib/civil-date";
import { workspaceYear } from "./helpers";
import { boundedDateSchema } from "./validation";
import { getYearEndMonth } from "./workspaces";

export async function getGivingYear(
  workspaceId: string,
  { year, today }: { year?: number; today?: string },
) {
  const month = await getYearEndMonth(workspaceId);
  // January 1 always belongs to the workspace year ending in that calendar year.
  if (year !== undefined) return workspaceYear(`${year}-01-01`, month);
  const date = today === undefined ? localDateString() : boundedDateSchema.parse(today);
  return workspaceYear(date, month);
}

export async function getGivingRange(workspaceId: string, params: URLSearchParams) {
  const startDate = params.get("startDate");
  const endDate = params.get("endDate");
  if (startDate !== null && endDate !== null) return { startDate, endDate };

  const current = await getGivingYear(workspaceId, { today: params.get("today") ?? undefined });
  return { startDate: startDate ?? current.startDate, endDate: endDate ?? current.endDate };
}
