import type { TransactionImportMapping } from "@/lib/transaction-import";

/**
 * Files Sika knows by their column headings. The headings and rules come from
 * published descriptions, not from files we have been given, so every one is
 * treated as a suggestion the review shows and the user can change.
 */
export interface ImportLayout {
  name: string;
  mapping: TransactionImportMapping;
  /** Columns that can name the other party, tried in order when the mapped one is empty. */
  payeeColumns?: string[];
  /** Why this row moved no money, or null when it did. */
  notMoved?: (source: Record<string, string>) => string | null;
  /** A column holding the full amount, fee included, to check the arithmetic against. */
  totalColumn?: string;
}

function completedOnly(source: Record<string, string>) {
  const state = source.State?.trim();
  return state && state.toUpperCase() !== "COMPLETED"
    ? `Marked ${state.toUpperCase()} in the file, so no money moved`
    : null;
}

const has = (headers: string[], ...names: string[]) => names.every((name) => headers.includes(name));

export class UnsupportedLayoutError extends Error {}

export function findImportLayout(headers: string[], rows: Record<string, string>[]): ImportLayout | null {
  if (has(headers, "TransferWise ID", "Running Balance")) {
    // Wise's accounting version gives each fee its own row, so it is not inside the payment.
    const feesHaveRows = rows.some((row) => /^FEE\b/i.test(row["TransferWise ID"] ?? ""));
    return {
      name: "Wise balance statement",
      mapping: {
        date: "Date", amount: "Amount", payee: "Payee Name", notes: "Description", externalId: "TransferWise ID",
        originalCurrency: "Exchange To", originalAmount: "Exchange To Amount",
        includedFee: feesHaveRows ? null : "Total fees",
        type: null,
      },
      payeeColumns: ["Merchant", "Payer Name"],
    };
  }
  if (has(headers, "Direction", "Source amount (after fees)", "Target amount (after fees)")) {
    throw new UnsupportedLayoutError(
      "This is Wise’s transaction history, which does not show how each payment changed your balance. In Wise, open the balance and download its statement as a CSV instead.",
    );
  }
  if (has(headers, "Started Date", "Completed Date", "Fee", "State")) {
    return {
      name: "Revolut statement",
      mapping: { date: "Completed Date", amount: "Amount", notes: "Description", addedFee: "Fee", type: null },
      notMoved: completedOnly,
    };
  }
  if (has(headers, "Date completed (UTC)", "Orig currency", "Orig amount", "Payment currency", "State")) {
    return {
      name: "Revolut Business statement",
      mapping: {
        date: "Date completed (UTC)", amount: "Amount", payee: "Description", notes: "Reference", externalId: "ID",
        originalCurrency: "Orig currency", originalAmount: "Orig amount", addedFee: "Fee", type: null,
      },
      payeeColumns: ["Beneficiary name", "Payer"],
      notMoved: completedOnly,
      totalColumn: "Total amount",
    };
  }
  return null;
}
