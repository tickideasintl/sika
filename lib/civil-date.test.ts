import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { formatCalendarDate, localDateString } from "./civil-date";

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
});
