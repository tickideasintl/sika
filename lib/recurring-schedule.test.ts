import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getNextScheduledAmountChange,
  getOccurrenceDueDay,
  isDateWithinScheduleBounds,
  isScheduleActiveOnDate,
  isScheduleEndedAsOf,
  resolveEffectiveAmount,
} from "./recurring-schedule";

describe("recurring schedule lifecycle helpers", () => {
  it("checks inclusive start and end date bounds", () => {
    assert.equal(isDateWithinScheduleBounds("2026-05-15", {}), true);
    assert.equal(
      isDateWithinScheduleBounds("2026-05-15", { startDate: "2026-05-15", endDate: "2026-05-15" }),
      true,
    );
    assert.equal(
      isDateWithinScheduleBounds("2026-05-14", { startDate: "2026-05-15" }),
      false,
    );
    assert.equal(
      isDateWithinScheduleBounds("2026-05-16", { endDate: "2026-05-15" }),
      false,
    );
  });

  it("treats inactive schedules or past end dates as ended", () => {
    assert.equal(isScheduleEndedAsOf({ isActive: false, endDate: null }, "2026-05-15"), true);
    assert.equal(
      isScheduleEndedAsOf({ isActive: true, endDate: "2026-05-14" }, "2026-05-15"),
      true,
    );
    assert.equal(
      isScheduleEndedAsOf({ isActive: true, endDate: "2026-05-15" }, "2026-05-15"),
      false,
    );
    assert.equal(
      isScheduleEndedAsOf({ isActive: true, endDate: null }, "2026-05-15"),
      false,
    );
  });

  it("checks active status together with date bounds", () => {
    assert.equal(
      isScheduleActiveOnDate(
        { isActive: true, startDate: "2026-04-01", endDate: "2026-06-30" },
        "2026-05-01",
      ),
      true,
    );
    assert.equal(
      isScheduleActiveOnDate(
        { isActive: false, startDate: "2026-04-01", endDate: "2026-06-30" },
        "2026-05-01",
      ),
      false,
    );
    assert.equal(
      isScheduleActiveOnDate(
        { isActive: true, startDate: "2026-06-01", endDate: null },
        "2026-05-01",
      ),
      false,
    );
  });

  it("resolves effective-dated amount changes and finds the next scheduled change", () => {
    const changes = [
      { amount: 100, effectiveFrom: "2026-01-01" },
      { amount: 115, effectiveFrom: "2026-05-01" },
      { amount: 130, effectiveFrom: "2026-09-01" },
    ];

    assert.equal(resolveEffectiveAmount(90, changes, "2025-12-15"), 90);
    assert.equal(resolveEffectiveAmount(90, changes, "2026-01-01"), 100);
    assert.equal(resolveEffectiveAmount(90, changes, "2026-04-30"), 100);
    assert.equal(resolveEffectiveAmount(90, changes, "2026-05-01"), 115);
    assert.equal(resolveEffectiveAmount(90, changes, "2026-08-31"), 115);
    assert.equal(resolveEffectiveAmount(90, changes, "2026-09-01"), 130);

    assert.deepEqual(getNextScheduledAmountChange(changes, "2026-05-01"), {
      amount: 130,
      effectiveFrom: "2026-09-01",
    });
    assert.equal(getNextScheduledAmountChange(changes, "2026-09-01"), null);
  });

  it("extracts occurrence due day from frozen due_date before falling back to dayOfMonth", () => {
    assert.equal(getOccurrenceDueDay(25, "2026-11-05"), 5);
    assert.equal(getOccurrenceDueDay(25, null), 25);
    assert.equal(getOccurrenceDueDay(25, undefined), 25);
    assert.equal(getOccurrenceDueDay(25, "invalid"), 25);
  });
});
