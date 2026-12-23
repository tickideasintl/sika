export interface StatementPaymentEvidence {
  amount: number | null;
  credits: number;
  interestAdjustment: number;
}

export function getStatementPaymentEvidence(
  fields: { payments?: number; paymentsAndCredits?: number; credits?: number },
  loan?: { principalPaid: number | null; interestPaid: number | null; interestCharged: number | null },
): StatementPaymentEvidence | null {
  const { payments, paymentsAndCredits, credits } = fields;
  const knownAmount = payments ?? (loan?.principalPaid != null
    ? loan.principalPaid + (loan.interestPaid ?? 0)
    : null);
  const amount = knownAmount ?? (paymentsAndCredits != null && credits != null && paymentsAndCredits >= credits
    ? paymentsAndCredits - credits
    : null);
  if (amount == null && credits == null) return null;
  return {
    amount: amount == null ? null : toCents(amount) / 100,
    credits: toCents(credits ?? (paymentsAndCredits != null && amount != null
      ? Math.max(0, paymentsAndCredits - amount)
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

export function getLegacyStatementPayment(notes: string | null) {
  const entries = notes?.split("; ") ?? [];
  const getAmount = (label: string) => {
    const entry = entries.find((part) => part.startsWith(`${label}: £`));
    const amount = entry?.slice(label.length + 3);
    return amount && /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(amount)
      ? Number(amount.replaceAll(",", ""))
      : undefined;
  };
  return getStatementPaymentEvidence({
    payments: getAmount("Payments"),
    paymentsAndCredits: getAmount("Payments and credits"),
    credits: getAmount("Credits"),
  });
}
