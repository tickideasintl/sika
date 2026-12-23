import type { ApiLoanGiven, LoanStatus } from "@/types";

export const loanStatusFilters = [
  { value: "active", label: "Active", emptyTitle: "No active loans" },
  { value: "repaid", label: "Repaid", emptyTitle: "No repaid loans" },
  { value: "written-off", label: "Written off", emptyTitle: "No written-off loans" },
  { value: "all", label: "All", emptyTitle: "No loans given" },
] as const;

export type LoanStatusFilter = (typeof loanStatusFilters)[number]["value"];

const statusBuckets: Record<LoanStatus, Exclude<LoanStatusFilter, "all">> = {
  active: "active",
  partially_repaid: "active",
  fully_repaid: "repaid",
  defaulted: "written-off",
};

export function parseLoanStatusFilter(value: string | null): LoanStatusFilter {
  return loanStatusFilters.find((filter) => filter.value === value)?.value ?? "active";
}

export function bucketLoans<T extends { status: LoanStatus }>(loans: T[]) {
  const buckets: Record<LoanStatusFilter, T[]> = {
    active: [],
    repaid: [],
    "written-off": [],
    all: loans,
  };
  for (const loan of loans) {
    buckets[statusBuckets[loan.status]].push(loan);
  }
  return buckets;
}

type LoanBalance = Pick<ApiLoanGiven, "status" | "amount" | "outstanding_balance"> & {
  interest: Pick<ApiLoanGiven["interest"], "interest_outstanding">;
};

export function summariseActiveLoans(loans: LoanBalance[]) {
  const { active } = bucketLoans(loans);
  let totalLent = 0;
  let totalOutstanding = 0;
  let totalInterestOutstanding = 0;
  for (const loan of active) {
    totalLent += loan.amount;
    totalOutstanding += loan.outstanding_balance;
    totalInterestOutstanding += loan.interest.interest_outstanding;
  }
  return {
    active_count: active.length,
    total_lent: Math.round(totalLent * 100) / 100,
    total_outstanding: Math.round(totalOutstanding * 100) / 100,
    total_interest_outstanding: Math.round(totalInterestOutstanding * 100) / 100,
  };
}

export function summariseWrittenOffLoan(
  interest: Pick<ApiLoanGiven["interest"], "interest_paid" | "expected_interest" | "payoff_today">,
) {
  return {
    interestCollected: interest.interest_paid,
    agreedInterest: interest.expected_interest,
    amountWrittenOff: interest.payoff_today,
  };
}
