import assert from "node:assert/strict";
import { test } from "node:test";
import { toLoan } from "@/app/api/loans-given/serialize";
import { summariseLoanInterest } from "./loan-interest";
import {
  bucketLoans,
  parseLoanStatusFilter,
  summariseActiveLoans,
  summariseWrittenOffLoan,
} from "./loans-given-view";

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

test("legacy loans marked fully repaid with interest still due count as active", () => {
  const row = {
    id: "legacy-loan",
    userId: "user",
    workspaceId: "workspace",
    borrowerName: "Legacy loan",
    amount: "1000",
    outstandingBalance: "0",
    status: "fully_repaid",
    loanDate: "2025-01-15",
    expectedPaybackDate: null,
    accrualStoppedOn: null,
    interestRate: "1",
    notes: null,
    createdAt: new Date("2025-01-15"),
    updatedAt: new Date("2025-04-15"),
  } as const;
  const interest = summariseLoanInterest({
    principal: 1000,
    monthlyRatePercent: 1,
    loanDate: row.loanDate,
    expectedPaybackDate: null,
    accrualStoppedOn: null,
    repayments: [{ amount: 1000, repaymentDate: "2025-04-15" }],
    today: "2025-06-15",
  });

  const loan = toLoan({ row, interest });
  const writtenOff = toLoan({ row: { ...row, status: "defaulted" }, interest });
  const buckets = bucketLoans([loan, writtenOff]);

  assert.equal(loan.status, "partially_repaid");
  assert.deepEqual(buckets.active, [loan]);
  assert.equal(buckets.active[0].interest.interest_outstanding, 30);
  assert.deepEqual(buckets.repaid, []);
  assert.deepEqual(buckets["written-off"], [writtenOff]);
  assert.deepEqual(summariseActiveLoans([loan, writtenOff]), {
    active_count: 1,
    total_lent: 1000,
    total_outstanding: 0,
    total_interest_outstanding: 30,
  });
});

test("summary totals include only Active loans and keep principal and interest separate", () => {
  assert.deepEqual(summariseActiveLoans([
    { status: "active", amount: 100.10, outstanding_balance: 100.10, interest: { interest_outstanding: 5.25 } },
    { status: "partially_repaid", amount: 250.25, outstanding_balance: 150.25, interest: { interest_outstanding: 2.15 } },
    { status: "fully_repaid", amount: 620, outstanding_balance: 0, interest: { interest_outstanding: 0 } },
    { status: "defaulted", amount: 300, outstanding_balance: 50, interest: { interest_outstanding: 50 } },
  ]), {
    active_count: 2,
    total_lent: 350.35,
    total_outstanding: 250.35,
    total_interest_outstanding: 7.40,
  });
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
