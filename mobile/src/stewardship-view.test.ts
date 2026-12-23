import assert from "node:assert/strict";
import { test } from "node:test";
import { earlierPlanReserves } from "./stewardship-view";
import type { BucketReserveSummary } from "./storage/types";

function reserve(name: string, planId: string, reservedMinor: number, fulfilledMinor = 0): BucketReserveSummary {
  return {
    bucket: {
      id: name, workspaceId: "workspace", planId, key: name, name, basisPoints: 1000,
      isTithe: false, isGivingReserve: name === "giving", sortOrder: 0,
    },
    reservedMinor, fulfilledMinor, remainingReserveMinor: reservedMinor - fulfilledMinor,
  };
}

test("shows populated earlier allocations, including non-giving and fully fulfilled buckets", () => {
  const savings = reserve("savings", "earlier", 1500);
  const giving = reserve("giving", "earlier", 500, 500);
  const empty = reserve("groceries", "earlier", 0);
  const current = reserve("expenses", "active", 4000);
  assert.deepEqual(earlierPlanReserves([savings, giving, empty, current], "active"), [savings, giving]);
  assert.deepEqual(earlierPlanReserves([], "active"), []);
});
