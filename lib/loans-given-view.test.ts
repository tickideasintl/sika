import assert from "node:assert/strict";
import { test } from "node:test";
import { summariseLoanInterest } from "./loan-interest";
import { bucketLoans, parseLoanStatusFilter, summariseWrittenOffLoan } from "./loans-given-view";

test("partially repaid and overdue loans still count as active", () => {
  const active = { status: "active", expected_payback_date: null } as const;
  const overdue = { status: "partially_repaid", expected_payback_date: "2025-01-01" } as const;
  const repaid = { status: "fully_repaid", expected_payback_date: "2025-01-01" } as const;
  const writtenOff = { status: "defaulted", expected_payback_date: "2025-01-01" } as const;
  const loans = [active, repaid, overdue, writtenOff];

  assert.deepEqual(bucketLoans(loans), {
    active: [active, overdue],
    repaid: [repaid],
    "written-off": [writtenOff],
    all: loans,
  });
});

test("missing and invalid status filters fall back to Active", () => {
  assert.equal(parseLoanStatusFilter(null), "active");
  assert.equal(parseLoanStatusFilter("defaulted"), "active");
  assert.equal(parseLoanStatusFilter("repaid"), "repaid");
  assert.equal(parseLoanStatusFilter("written-off"), "written-off");
  assert.equal(parseLoanStatusFilter("all"), "all");
});

test("a write-off distinguishes cash collected, agreed interest, and the frozen balance", () => {
  const interest = summariseLoanInterest({
    principal: 10_000,
    monthlyRatePercent: 3.5,
    loanDate: "2025-01-15",
    expectedPaybackDate: "2025-11-15",
    accrualStoppedOn: "2025-09-15",
    repayments: [{ amount: 12_000, repaymentDate: "2025-09-15" }],
    today: "2025-12-15",
  });
  assert.equal(interest.accruedInterest, 2800);
  assert.deepEqual(summariseWrittenOffLoan({
    interest_paid: interest.interestPaid,
    payoff_today: interest.payoffToday,
    expected_interest: interest.expectedInterest,
  }), {
    interestCollected: 2000,
    agreedInterest: 3500,
    amountWrittenOff: 800,
  });
});

test("a write-off includes unpaid principal and doesn't invent agreed interest", () => {
  assert.deepEqual(summariseWrittenOffLoan({
    interest_paid: 0,
    payoff_today: 600,
    expected_interest: null,
  }), {
    interestCollected: 0,
    agreedInterest: null,
    amountWrittenOff: 600,
  });
});
