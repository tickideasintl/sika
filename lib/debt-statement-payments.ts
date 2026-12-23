export interface StatementPaymentEvidence {
  amount: number | null;
  credits: number;
  interestAdjustment: number;
}

interface LoanPaymentFields {
  principalPaid: number | null;
  interestPaid: number | null;
  interestCharged: number | null;
}

export function getStatementPaymentEvidence(
  fields: { payments?: number; paymentsAndCredits?: number; credits?: number },
  loan?: LoanPaymentFields,
): StatementPaymentEvidence | null {
  const { payments, paymentsAndCredits, credits } = fields;
  const amount = payments ?? (loan?.principalPaid != null
    ? loan.principalPaid + (loan.interestPaid ?? 0)
    : null);
  if (amount == null && credits == null) return null;
  return {
    amount: amount == null ? null : toCents(amount) / 100,
    credits: toCents(Math.max(credits ?? 0, paymentsAndCredits != null && amount != null
      ? paymentsAndCredits - amount
      : 0)) / 100,
    interestAdjustment: loan?.interestCharged == null ? (loan?.interestPaid ?? 0) : 0,
  };
}

export function toCents(amount: number) {
  return Math.round(amount * 100);
}

export function getMissingStatementPayment(expected: number | null, recorded: number) {
  if (expected == null) return 0;
  const difference = toCents(expected) - toCents(recorded);
  return difference > 1 ? difference / 100 : 0;
}

export function getReconciledPaymentShortfall(expected: number | null, recorded: number, residual: number) {
  const missing = getMissingStatementPayment(expected, recorded);
  return missing > 0 && Math.abs(toCents(residual) + toCents(missing)) <= 1 ? missing : 0;
}

export function getLegacyStatementPayment(notes: string | null, loan?: LoanPaymentFields) {
  const entries = notes?.split("; ") ?? [];
  const getAmount = (label: string) => {
    const prefix = `${label}: `;
    const entry = entries.find((part) => part.startsWith(prefix));
    const formatted = entry?.slice(prefix.length);
    const amount = formatted?.match(/^(?:(?:[A-Z]{1,4}(?:\s+[A-Z]{2,3})?|[A-Z][a-z]\.)\s+|[A-Z]*\p{Sc}\s*)((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?)$/u)?.[1];
    return amount == null ? undefined : Number(amount.replaceAll(",", ""));
  };
  return getStatementPaymentEvidence({
    payments: getAmount("Payments"),
    paymentsAndCredits: getAmount("Payments and credits"),
    credits: getAmount("Credits"),
  }, loan);
}
