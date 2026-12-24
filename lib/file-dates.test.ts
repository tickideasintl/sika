import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { likelyDateOrder, readFileDates } from "./file-dates";
import { analyzeQifImport } from "./structured-transaction-import";
import { analyzeTransactionImport } from "./transaction-import";

describe("dates in imported files", () => {
  it("reads dates that have only one meaning, in any order", () => {
    const dates = readFileDates([], { fallback: "day" });
    for (const raw of [
      "2026-12-07", "2026/12/7", "20261207", "2026-12-07 14:02:11", "2026-12-07T14:02:11Z",
      "7 Dec 2026", "07-Dec-26", "7 December 2026", "Dec 7, 2026",
    ]) {
      assert.equal(dates.read(raw), "2026-12-07", raw);
      assert.equal(dates.other(raw), null, raw);
    }
    for (const raw of ["", "not-a-date", "2026-02-30", "30/02/2026", "7 Foo 2026", "07/12/2026 or later", "12.50"]) {
      assert.equal(dates.read(raw), null, raw);
    }
  });

  it("asks when a file could be read either way, and follows the answer", () => {
    const raws = ["07/12/2026", "05/05/2026"];
    const day = readFileDates(raws, { fallback: "day" });
    assert.deepEqual(day.example, { raw: "07/12/2026", date: "2026-12-07" });
    assert.equal(day.ambiguous, true);
    assert.equal(day.other("07/12/2026"), "2026-07-12");
    const month = readFileDates(raws, { chosen: "month", fallback: "day" });
    assert.equal(month.read("07/12/2026"), "2026-07-12");
    assert.equal(readFileDates(["05/05/2026"], { fallback: "day" }).ambiguous, false);
  });

  it("lets one date settle the whole file, whatever was chosen", () => {
    const british = readFileDates(["07/12/2026", "25/12/2026"], { chosen: "month", fallback: "month" });
    assert.deepEqual([british.ambiguous, british.read("07/12/2026")], [false, "2026-12-07"]);
    const american = readFileDates(["07/12/2026", "12/25/2026"], { fallback: "day" });
    assert.deepEqual([american.ambiguous, american.read("07/12/2026")], [false, "2026-07-12"]);
  });

  it("refuses dates that do not fit when a file mixes both orders", () => {
    const mixed = readFileDates(["25/12/2026", "12/25/2026"], { fallback: "day" });
    assert.deepEqual([mixed.ambiguous, mixed.mixed], [true, true]);
    assert.equal(mixed.read("12/25/2026"), null);
    assert.match(mixed.problem("12/25/2026"), /cannot be read day first/);
  });

  it("reads QIF spacing and apostrophes", () => {
    const dates = readFileDates(["12/ 7'26"], { fallback: "month" });
    assert.equal(dates.read("12/ 7'26"), "2026-12-07");
  });

  it("suggests month first only for US dollars", () => {
    assert.deepEqual([likelyDateOrder("USD"), likelyDateOrder("GBP"), likelyDateOrder("NGN")], ["month", "day", "day"]);
  });

  it("no longer reads a British QIF or CSV date as American", () => {
    const qif = "!Type:Bank\nD07/12/2026\nT-10.00\n^";
    const csv = "Date,Amount\n07/12/2026,-10.00";
    for (const analyze of [
      (currency: string, order?: "day" | "month") => analyzeQifImport(qif, currency, order),
      (currency: string, order?: "day" | "month") => analyzeTransactionImport(csv, undefined, currency, order),
    ]) {
      const pounds = analyze("GBP");
      assert.equal(pounds.validRows[0].date, "2026-12-07");
      assert.equal(pounds.dates.ambiguous, true);
      assert.deepEqual(Object.values(pounds.dates.swapped), ["2026-07-12"]);
      assert.equal(analyze("USD").validRows[0].date, "2026-07-12");
      assert.equal(analyze("GBP", "month").validRows[0].date, "2026-07-12");
    }
  });
});
