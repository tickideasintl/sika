import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { vatPieces } from "./invoices";
import { paymentParts } from "./payment-parts";
import { countedAmount, countsAs } from "./refunds";
import { getIncomeBasisMinor, isEligibleIncome } from "./stewardship";

describe("how a refund counts", () => {
  it("lowers the side it undoes, and leaves every other payment alone", () => {
    assert.deepEqual(
      (["income", "expense", "giving"] as const).map((type) => [countsAs({ type }), countsAs({ type, isRefund: true })]),
      [["income", "expense"], ["expense", "income"], ["giving", "giving"]],
    );
    assert.deepEqual([countedAmount(20, {}), countedAmount(20, { isRefund: false }), countedAmount(20, { isRefund: true })], [20, 20, -20]);
  });

  it("owes the same VAT whether or not a payment is marked, on the side it undoes", () => {
    const read = (isRefund: boolean) => vatPieces({
      payments: [
        { id: "supplier", type: "income", amount: 12_000, vat: 2000, date: "2026-11-02", isRefund },
        { id: "client", type: "expense", amount: 3000, vat: 500, date: "2026-11-02", isRefund },
      ],
      invoices: [],
    }, "payments").map(({ direction, owed }) => [direction, owed]);
    assert.deepEqual(read(false), [["sales", 2000], ["costs", -500]]);
    assert.deepEqual(read(true), [["costs", 2000], ["sales", -500]]);
  });

  it("calls all of a marked payment paid back, with or without a credit note", () => {
    const paid = { amount: 6000, fee: 0, vat: 1000, original: null, place: { projectId: null, costId: null, clientId: "juno" }, isRefund: true };
    assert.deepEqual(paymentParts(paid, []).map(({ refunded }) => refunded), [{ amount: 6000, vat: 1000 }]);
    const note = { invoiceId: "CN-1", amount: 4000, vat: 667, place: null, isRefund: true };
    assert.deepEqual(paymentParts(paid, [note]).map(({ amount, refunded }) => [amount, refunded]), [[6000, { amount: 6000, vat: 1000 }]]);
  });

  it("gives from income without a client's refund, on either basis", () => {
    const plan = { incomeBasis: "gross", includeReimbursements: false, eligibleCategories: [] as string[] } as const;
    const back = { type: "expense", status: "cleared", amount: 120, vatAmount: 20, category: "Refunds", isRefund: true };
    assert.equal(isEligibleIncome(back, plan), true, "the word in its category does not leave it out");
    assert.equal(getIncomeBasisMinor(back, plan), -10_000);
    assert.equal(isEligibleIncome({ ...back, type: "income" }, plan), false, "money back on a purchase is not income");
  });
});
