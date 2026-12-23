import assert from "node:assert/strict";
import { it } from "node:test";
import { getLegacyStatementPayment, getMissingStatementPayment, getStatementPaymentEvidence } from "./debt-statement-payments";

it("reads legacy payment notes in different workspace currencies", () => {
  for (const currency of ["GBP", "USD", "EUR", "CAD", "JPY", "KWD", "CHF", "NGN"]) {
    const formatter = new Intl.NumberFormat("en-GB", { style: "currency", currency });
    assert.deepEqual(getLegacyStatementPayment(`Payments: ${formatter.format(1234)}; Credits: ${formatter.format(10)}`), {
      amount: 1234, credits: 10, interestAdjustment: 0,
    }, currency);
  }
  assert.equal(getLegacyStatementPayment("Payments: about 100.00"), null);
});

it("separates cash from credits and does not guess when only a combined total is reported", () => {
  assert.equal(getStatementPaymentEvidence({ paymentsAndCredits: 100 }), null);
  const expected = { amount: 90, credits: 10, interestAdjustment: 0 };
  assert.deepEqual(getStatementPaymentEvidence({ paymentsAndCredits: 100, payments: 90 }), expected);
});

it("does not turn cashback into a cash payment when only the refund is itemised", () => {
  const combined = { paymentsAndCredits: 100, credits: 10 };
  assert.deepEqual(getStatementPaymentEvidence(combined), {
    amount: null, credits: 10, interestAdjustment: 0,
  });
  assert.deepEqual(getStatementPaymentEvidence({ ...combined, payments: 70 }), {
    amount: 70, credits: 30, interestAdjustment: 0,
  });
});

it("uses a loan's printed components without dropping interest from the actual payment", () => {
  assert.deepEqual(getStatementPaymentEvidence({}, {
    principalPaid: 240, interestPaid: 61.38, interestCharged: null,
  }), { amount: 301.38, credits: 0, interestAdjustment: 61.38 });
});

it("records only a positive shortfall of more than one penny", () => {
  assert.equal(getMissingStatementPayment(100, 20.01), 79.99);
  assert.equal(getMissingStatementPayment(100, 99.99), 0);
  assert.equal(getMissingStatementPayment(100, 110), 0);
});
