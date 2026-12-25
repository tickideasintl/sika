import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EarlierPayment, type RefundCandidate, suggestRefund } from "./refund-suggestions";

const bought: EarlierPayment = { type: "expense", payee: "Amazon", amount: 50, date: "2026-11-03", category: "Shopping" };
const back: RefundCandidate = { type: "income", payee: "Amazon", amount: 20, date: "2026-12-02" };
const suggest = (payment: Partial<RefundCandidate>, ...earlier: Partial<EarlierPayment>[]) =>
  suggestRefund({ ...back, ...payment }, earlier.map((row) => ({ ...bought, ...row })), "GBP");

describe("suggesting what a payment refunds", () => {
  it("names the purchase it may be a refund of, and says why", () => {
    const found = suggest({}, {});
    assert.equal(found?.category, "Shopping");
    assert.match(found!.reason, /^You paid Amazon £50\.00 on .*Nov.* in Shopping\.$/);
  });

  it("works the other way for a client", () => {
    const found = suggest({ type: "expense", payee: "Juno Cafe" }, { type: "income", payee: "Juno Cafe Ltd", category: "Sales" });
    assert.equal(found?.category, "Sales");
    assert.match(found!.reason, /^Juno Cafe Ltd paid you £50\.00/);
  });

  it("finds a shop whose name the bank writes differently", () => {
    for (const payee of ["AMAZON.CO.UK*2K4", "amazon refund", "Refund: Amazon"]) assert.equal(suggest({ payee }, {})?.category, "Shopping", payee);
    assert.equal(suggest({ payee: "BP" }, { payee: "BP Garage" }), null, "a short name could be inside anything");
    assert.equal(suggest({ payee: "BP" }, { payee: "bp" })?.category, "Shopping");
  });

  it("uses the notes of a payment with no payee, as many bank files leave it", () => {
    const found = suggest({ payee: null, notes: "AMAZON REFUND" }, { payee: null, notes: "Amazon.co.uk" });
    assert.equal(found?.category, "Shopping");
    assert.match(found!.reason, /^You paid Amazon\.co\.uk £50\.00/);
    assert.equal(suggest({}, { payee: "Tesco", notes: "Cheaper than Amazon" }), null, "only when there is no payee");
  });

  it("prefers the same amount, then the latest", () => {
    const exact = { amount: 20, date: "2026-10-01", category: "Books" };
    const later = { date: "2026-11-20", category: "Gifts" };
    assert.equal(suggest({}, {}, exact, later)?.category, "Books");
    assert.equal(suggest({}, {}, later)?.category, "Gifts");
  });

  it("says nothing without a reason to", () => {
    assert.equal(suggest({}), null);
    assert.equal(suggest({ payee: null }, { payee: null }), null);
    assert.equal(suggest({}, { payee: "Tesco" }), null);
    assert.equal(suggest({}, { type: "income" }), null, "the same way");
    assert.equal(suggest({ amount: 50.01 }, {}), null, "more than was paid");
    assert.equal(suggest({}, { date: "2026-12-03" }), null, "before it was bought");
    assert.equal(suggest({}, { date: "2026-05-01" }), null, "too long ago");
    assert.equal(suggest({ type: "giving" }, {}), null);
    assert.equal(suggest({ payee: "Refundable Ltd" }), null, "only the word itself");
  });

  it("takes the bank's word for it, without inventing a category", () => {
    assert.deepEqual(suggest({ payee: "Card reversal" }), { category: null, reason: "Its name or notes say it is a refund." });
    assert.equal(suggest({ notes: "Refund for two orders", amount: 90 }, {})?.category, "Shopping", "several purchases at once");
  });
});
