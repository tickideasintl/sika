import type { BucketReserveSummary } from "./storage/types";

export function earlierPlanReserves(reserves: BucketReserveSummary[], activePlanId?: string) {
  return reserves.filter(({ bucket, reservedMinor, remainingReserveMinor }) =>
    bucket.planId !== activePlanId && (reservedMinor !== 0 || remainingReserveMinor !== 0),
  );
}
