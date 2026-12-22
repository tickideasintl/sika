import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { formatCalendarDate, localDateOffsetString, localDateString } from "./civil-date";
import { dashboardDateRange } from "./dashboard-period";

describe("calendar date display", () => {
  const originalTimeZone = process.env.TZ;
  after(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });

  it("preserves the weekday and day of a civil date in westward time zones", () => {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(
      formatCalendarDate("2026-07-19", { weekday: "long", day: "numeric", month: "long" }),
      "Sunday 19 July",
    );
    assert.equal(formatCalendarDate("2026-07-19T00:30:00Z"), "18/07/2026");
    assert.equal(localDateString(new Date("2026-07-19T00:30:00Z")), "2026-07-18");
  });

  it("uses the next civil day for defaults east of the date line", () => {
    process.env.TZ = "Pacific/Kiritimati";
    assert.equal(formatCalendarDate("2026-07-19"), "19/07/2026");
    assert.equal(localDateString(new Date("2026-07-19T12:30:00Z")), "2026-07-20");
  });

  it("anchors the dashboard range to the viewer's date on either side of UTC", () => {
    const instant = new Date("2026-07-19T10:30:00Z");
    process.env.TZ = "Pacific/Kiritimati";
    assert.deepEqual(dashboardDateRange("week", instant), {
      startDate: "2026-07-13",
      endDate: "2026-07-20",
    });
    process.env.TZ = "Pacific/Pago_Pago";
    assert.deepEqual(dashboardDateRange("week", instant), {
      startDate: "2026-07-11",
      endDate: "2026-07-18",
    });
  });

  it("computes local date offsets across month and year boundaries", () => {
    assert.equal(localDateOffsetString(-1, new Date(2026, 2, 1)), "2026-02-28");
    assert.equal(localDateOffsetString(-1, new Date(2026, 0, 1)), "2025-12-31");
  });
});
