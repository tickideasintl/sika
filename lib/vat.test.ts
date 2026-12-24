import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { navGroups, visibleNavItems } from "../components/dashboard/nav-items";
import { calendarQuarterStart, canUseVat, draftVat, keptVatDraft, savedVatDraft, vatCaption, type VatChoice } from "./vat";

const saved = (amount: number, vat_amount: number | null, extra = {}) =>
  savedVatDraft({ amount, vat_amount, vat_settlement: false, fee_amount: null, ...extra });

describe("the VAT choices on a payment", () => {
  it("saves each choice and reads the same one back", () => {
    const cases: [VatChoice, string, number | null, boolean][] = [
      ["unchecked", "", null, false],
      ["none", "", 0, false],
      ["standard", "", 70, false],
      ["all", "", 420, false],
      ["own", "35.00", 35, false],
      ["hmrc", "", 420, true],
    ];
    for (const [choice, own, vatAmount, vatSettlement] of cases) {
      assert.deepEqual(draftVat({ choice, own }, { amount: "420" }), { vatAmount, vatSettlement }, choice);
      assert.deepEqual(saved(420, vatAmount, { vat_settlement: vatSettlement }), { choice, own }, choice);
    }
  });

  it("never counts a transfer fee as VAT", () => {
    const payment = { amount: 122, fee: 2 };
    assert.deepEqual(draftVat({ choice: "standard", own: "" }, payment), { vatAmount: 20, vatSettlement: false });
    assert.deepEqual(draftVat({ choice: "all", own: "" }, payment), { vatAmount: 120, vatSettlement: false });
    assert.deepEqual(draftVat({ choice: "own", own: "120.01" }, payment), {
      error: "The VAT cannot be more than the payment without its fee",
    });
    assert.equal(saved(122, 20, { fee_amount: 2 }).choice, "standard");
  });

  it("keeps recorded VAT when only the total is corrected", () => {
    const payment = { amount: 120, vat_amount: 20, vat_settlement: false, fee_amount: null };
    assert.deepEqual(keptVatDraft(payment, { amount: "120" }), { choice: "standard", own: "" });
    assert.deepEqual(keptVatDraft(payment, { amount: "150" }), { choice: "own", own: "20.00" });
    assert.deepEqual(keptVatDraft({ ...payment, amount: 20 }, { amount: "25" }), { choice: "own", own: "20.00" });
    for (const [vat_amount, vat_settlement, choice] of [[null, false, "unchecked"], [0, false, "none"], [120, true, "hmrc"]] as const) {
      assert.equal(keptVatDraft({ ...payment, vat_amount, vat_settlement }, { amount: "150" }).choice, choice);
    }
  });

  it("asks for an amount that fits the payment", () => {
    assert.ok("error" in draftVat({ choice: "own", own: "" }, { amount: 10 }));
    assert.ok("error" in draftVat({ choice: "own", own: "10.01" }, { amount: 10 }));
  });

  it("describes a payment in the list, keeping none and not checked apart", () => {
    const caption = (vat_amount: number | null, extra = {}) => vatCaption(
      { amount: 420, date: "2026-10-01", type: "expense", vat_amount, vat_settlement: false, ...extra },
      "2026-10-01",
      (amount) => `£${amount}`,
    );
    assert.equal(caption(null), "VAT not checked");
    assert.equal(caption(null, { date: "2026-09-30" }), null);
    assert.equal(caption(0), "No VAT");
    assert.equal(caption(70), "£70 VAT");
    assert.equal(caption(420), "All VAT");
    assert.equal(caption(420, { vat_settlement: true }), "HMRC payment");
    assert.equal(caption(null, { type: "giving" }), null);
  });
});

describe("where VAT is offered", () => {
  it("is only for businesses kept in pounds", () => {
    assert.ok(canUseVat({ type: "business", currency: "GBP" }));
    assert.ok(!canUseVat({ type: "personal", currency: "GBP" }));
    assert.ok(!canUseVat({ type: "business", currency: "USD" }));
  });

  it("is listed only while VAT is on, and nothing else in the navigation moves", () => {
    const labels = (vatOn: boolean) => navGroups.flatMap((group) => visibleNavItems(group, vatOn)).map(({ label }) => label);
    assert.ok(!labels(false).includes("VAT"));
    assert.deepEqual(labels(true).filter((label) => label !== "VAT"), labels(false));
  });

  it("suggests the start of the calendar quarter", () => {
    assert.equal(calendarQuarterStart("2026-12-24"), "2026-10-01");
    assert.equal(calendarQuarterStart("2026-01-01"), "2026-01-01");
    assert.equal(calendarQuarterStart("2026-06-30"), "2026-04-01");
    assert.equal(calendarQuarterStart("2026-09-30"), "2026-07-01");
  });
});
