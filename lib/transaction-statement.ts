import { exchangeRate, originalAmountText } from "@sika/core/foreign-payment";
import { workspaceYear } from "./db/helpers";

export type StatementPeriod = "week" | "month" | "quarter" | "year";
export type StatementFormat = "csv" | "html";

export type StatementRange = { startDate: string; endDate: string };

export type StatementTransaction = {
  id: string;
  date: string;
  payee: string | null;
  notes: string | null;
  category: string;
  accountId: string | null;
  accountName: string | null;
  type: "income" | "expense" | "giving";
  amount: string;
  currency: string;
  status: "pending" | "cleared" | "reconciled";
  originalCurrency?: string | null;
  originalAmount?: string | null;
  feeAmount?: string | null;
  vatAmount?: string | null;
  vatSettlement?: boolean;
  isRefund?: boolean;
};

export type TransactionStatement = {
  workspaceName: string;
  currency: string;
  /** Set when the workspace has VAT on. Other statements keep their usual columns. */
  showVat?: boolean;
  transactions: StatementTransaction[];
};

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function statementRange(period: StatementPeriod, date: string, yearEndMonth = 12): StatementRange | null {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return null;
  const anchor = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(anchor.getTime()) || isoDate(anchor) !== date) return null;

  if (period === "year") {
    const range = workspaceYear(date, yearEndMonth);
    return range.endDate.length === 10 ? range : null;
  }

  if (period === "week") {
    anchor.setUTCDate(anchor.getUTCDate() - (anchor.getUTCDay() + 6) % 7);
    const startDate = isoDate(anchor);
    anchor.setUTCDate(anchor.getUTCDate() + 6);
    if (anchor.getUTCFullYear() > 9999) return null;
    return { startDate, endDate: isoDate(anchor) };
  }

  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  const startMonth = period === "quarter" ? month - month % 3 : month;
  return {
    startDate: isoDate(new Date(Date.UTC(year, startMonth, 1))),
    endDate: isoDate(new Date(Date.UTC(year, startMonth + (period === "quarter" ? 3 : 1), 0))),
  };
}

export function statementFilename(period: StatementPeriod, range: StatementRange, format: StatementFormat) {
  return `sika-statement-${period}-${range.startDate}-${range.endDate}.${format}`;
}

function statementRow(transaction: StatementTransaction) {
  const incoming = transaction.type === "income";
  return {
    description: transaction.payee || transaction.notes || "",
    direction: incoming ? "incoming" : "outgoing",
    signedAmount: incoming ? transaction.amount : `-${transaction.amount}`,
  };
}

function foreignPayment(transaction: StatementTransaction) {
  const { originalCurrency, originalAmount, feeAmount } = transaction;
  if (!originalCurrency || !originalAmount) return null;
  return {
    currency: originalCurrency,
    amount: originalAmountText(originalAmount, originalCurrency),
    fee: feeAmount ?? "",
    rate: String(exchangeRate(transaction) ?? ""),
  };
}

function vatText({ type, vatAmount, vatSettlement, currency }: StatementTransaction) {
  if (type === "giving") return "";
  if (vatSettlement) return "HMRC payment";
  return vatAmount == null ? "Not checked" : `${vatAmount} ${htmlText(currency)}`;
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function csvText(value: string | null) {
  const text = value ?? "";
  return csvCell(/^(?:\s*[=+@-]|[\t\r\n])/.test(text) ? `'${text}` : text);
}

export function statementCsv({ transactions, showVat }: TransactionStatement) {
  const showRefunds = transactions.some(({ isRefund }) => isRefund);
  const header = [
    "date", "description", "category", "account", "account_id", "direction",
    "type", "signed_amount", "currency", "transaction_id", "status", "notes",
    "original_currency", "original_amount", "fee_amount", "exchange_rate",
    ...(showVat ? ["vat_amount", "vat_settlement"] : []),
    ...(showRefunds ? ["is_refund"] : []),
  ];
  const rows = transactions.map((transaction) => {
    const { description, direction, signedAmount } = statementRow(transaction);
    const foreign = foreignPayment(transaction);
    return [
      csvCell(transaction.date), csvText(description), csvText(transaction.category),
      csvText(transaction.accountName), csvText(transaction.accountId), csvCell(direction),
      csvCell(transaction.type), csvCell(signedAmount), csvText(transaction.currency),
      csvText(transaction.id), csvCell(transaction.status), csvText(transaction.notes),
      csvCell(foreign?.currency ?? ""), csvCell(foreign?.amount ?? ""),
      csvCell(foreign?.fee ?? ""), csvCell(foreign?.rate ?? ""),
      ...(showVat ? [csvCell(transaction.vatAmount ?? ""), csvCell(String(transaction.vatSettlement ?? false))] : []),
      ...(showRefunds ? [csvCell(String(transaction.isRefund ?? false))] : []),
    ].join(",");
  });
  return [header.join(","), ...rows].join("\r\n") + "\r\n";
}

function totalsByCurrency({ transactions, currency }: TransactionStatement) {
  const zero = BigInt(0);
  const totals = new Map<string, { incoming: bigint; outgoing: bigint }>();
  for (const transaction of transactions) {
    const total = totals.get(transaction.currency) ?? { incoming: zero, outgoing: zero };
    const amount = BigInt(transaction.amount.replace(".", ""));
    total[transaction.type === "income" ? "incoming" : "outgoing"] += amount;
    totals.set(transaction.currency, total);
  }
  if (!totals.size) totals.set(currency, { incoming: zero, outgoing: zero });
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function decimal(amount: bigint) {
  const sign = amount < BigInt(0) ? "-" : "";
  const digits = (sign ? -amount : amount).toString().padStart(3, "0");
  return `${sign}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function htmlText(value: string | null) {
  return (value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function statementHtml(statement: TransactionStatement, range: StatementRange) {
  const totals = totalsByCurrency(statement).map(([currency, { incoming, outgoing }]) => (
    `<tr><th scope="row">${htmlText(currency)}</th><td class="amount">${decimal(incoming)}</td><td class="amount">${decimal(outgoing)}</td><td class="amount">${decimal(incoming - outgoing)}</td></tr>`
  ));
  const showForeign = statement.transactions.some(foreignPayment);
  const rows = statement.transactions.map((transaction) => {
    const { description, signedAmount } = statementRow(transaction);
    const foreign = foreignPayment(transaction);
    const foreignCells = showForeign
      ? [
          foreign ? `${foreign.amount} ${foreign.currency}` : "",
          foreign?.fee ? `${foreign.fee} ${htmlText(transaction.currency)}` : "",
          foreign?.rate ?? "",
        ].map((cell) => `<td class="amount">${cell}</td>`).join("")
      : "";
    return `<tr><td>${transaction.date}</td><td>${htmlText(description)}</td><td>${htmlText(transaction.category)}</td><td>${htmlText(transaction.accountName) || "Unassigned"}</td><td>${transaction.type}${transaction.isRefund ? ", refund" : ""}</td><td class="amount">${signedAmount} ${htmlText(transaction.currency)}</td><td>${transaction.status}</td>${foreignCells}${statement.showVat ? `<td class="amount">${vatText(transaction)}</td>` : ""}</tr>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Sika transaction statement</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; max-width: 65rem; margin: 2rem auto; padding: 0 1.25rem; color: #171717; }
h1, h2 { line-height: 1.2; margin-bottom: .45em; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: .55em; border-bottom: 1px solid #ccc; vertical-align: top; overflow-wrap: anywhere; }
.amount { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
@media print { body { max-width: none; margin: 0; padding: 0; font-size: 10pt; } .table-wrap { overflow: visible; } tr { break-inside: avoid; } }
</style>
</head>
<body>
<h1>Transaction statement</h1>
<p>${htmlText(statement.workspaceName)}<br>${range.startDate} to ${range.endDate} (inclusive)</p>
<h2>Money in and out</h2>
<table>
<thead><tr><th scope="col">Currency</th><th scope="col" class="amount">Incoming</th><th scope="col" class="amount">Outgoing</th><th scope="col" class="amount">Net</th></tr></thead>
<tbody>${totals.join("\n")}</tbody>
</table>
<p>Includes pending, cleared and reconciled transactions. Outgoing includes expenses and giving. Account transfers are not included.${statement.showVat ? " Amounts include VAT, and payments to and from HMRC are counted." : ""}${statement.transactions.some(({ isRefund }) => isRefund) ? " Refunds count the way the money moved, so incoming and outgoing can differ from Reports." : ""}</p>
<h2>Transactions (${rows.length})</h2>
${rows.length ? `<div class="table-wrap"><table>
<thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Category</th><th scope="col">Account</th><th scope="col">Type</th><th scope="col" class="amount">Signed amount</th><th scope="col">Status</th>${showForeign ? '<th scope="col" class="amount">Original amount</th><th scope="col" class="amount">Fee included</th><th scope="col" class="amount">Rate</th>' : ""}${statement.showVat ? '<th scope="col" class="amount">VAT included</th>' : ""}</tr></thead>
<tbody>${rows.join("\n")}</tbody>
</table></div>` : "<p>No transactions in this period.</p>"}
</body>
</html>
`;
}
