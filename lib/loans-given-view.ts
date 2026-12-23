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

export function getLoanStatusBucket(status: LoanStatus) {
  return statusBuckets[status];
}

export function bucketLoans<T extends { status: LoanStatus }>(loans: T[]) {
  const buckets: Record<LoanStatusFilter, T[]> = {
    active: [],
    repaid: [],
    "written-off": [],
    all: loans,
  };
  for (const loan of loans) {
    buckets[getLoanStatusBucket(loan.status)].push(loan);
  }
  return buckets;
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
