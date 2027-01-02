import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  statementCsv,
  statementHtml,
  statementRange,
  type TransactionStatement,
} from "./transaction-statement";

const quarter = { startDate: "2024-01-01", endDate: "2024-03-31" };
const base = {
  date: "2024-02-29",
  category: 'Food, "etc."',
  accountId: "account-1",
  accountName: "Main",
  currency: "GBP",
  status: "reconciled",
} as const;
const statement: TransactionStatement = {
  workspaceName: "Home & <Family>",
  currency: "GBP",
  transactions: [
    { ...base, id: "income-1", type: "income", amount: "2.30", payee: null, notes: "Invoice 1" },
    { ...base, id: "expense-1", type: "expense", amount: "3.50", payee: " =1+1", notes: "First\nSecond" },
    { ...base, id: "giving-1", type: "giving", amount: "0.20", payee: "<script>Test</script>", notes: null },
    { ...base, id: "income-2", type: "income", amount: "1.00", payee: null, notes: null, currency: "USD" },
  ],
};

describe("transaction statement", () => {
  it("uses inclusive Monday–Sunday weeks, calendar months and calendar quarters", () => {
    const week = { startDate: "2024-12-30", endDate: "2025-01-05" };
    assert.deepEqual(statementRange("week", "2024-12-30"), week);
    assert.deepEqual(statementRange("week", "2025-01-05"), week);
    assert.deepEqual(statementRange("month", "2024-02-21"), {
      startDate: "2024-02-01", endDate: "2024-02-29",
    });
    assert.deepEqual(statementRange("quarter", "2024-03-01"), quarter);
    assert.deepEqual(statementRange("quarter", "2024-12-31"), {
      startDate: "2024-10-01", endDate: "2024-12-31",
    });
    assert.equal(statementRange("month", "2025-02-29"), null);
    assert.equal(statementRange("week", "2024-2-9"), null);
  });

  it("exports a rectangular CSV with signed amounts, status and spreadsheet-safe text", () => {
    const csv = statementCsv(statement);
    assert.equal(csv, [
      "date,description,category,account,account_id,direction,type,signed_amount,currency,transaction_id,status,notes,original_currency,original_amount,fee_amount,exchange_rate",
      '"2024-02-29","Invoice 1","Food, ""etc.""","Main","account-1","incoming","income","2.30","GBP","income-1","reconciled","Invoice 1","","","",""',
      `"2024-02-29","' =1+1","Food, ""etc.""","Main","account-1","outgoing","expense","-3.50","GBP","expense-1","reconciled","First\nSecond","","","",""`,
      '"2024-02-29","<script>Test</script>","Food, ""etc.""","Main","account-1","outgoing","giving","-0.20","GBP","giving-1","reconciled","","","","",""',
      '"2024-02-29","","Food, ""etc.""","Main","account-1","incoming","income","1.00","USD","income-2","reconciled","","","","",""',
      "",
    ].join("\r\n"));
    assert.equal(statementCsv({ ...statement, transactions: [] }), csv.split("\r\n")[0] + "\r\n");
  });

  it("summarizes exact totals by currency and escapes statement text", () => {
    const html = statementHtml(statement, quarter);
    assert.match(html, /2024-01-01 to 2024-03-31 \(inclusive\)/);
    assert.match(html, /GBP<\/th><td class="amount">2\.30<\/td><td class="amount">3\.70<\/td><td class="amount">-1\.40/);
    assert.match(html, /USD<\/th><td class="amount">1\.00<\/td><td class="amount">0\.00<\/td><td class="amount">1\.00/);
    assert.match(html, /Home &amp; &lt;Family&gt;/);
    assert.match(html, /&lt;script&gt;Test&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /Transactions \(4\)/);
    assert.match(statementHtml({ ...statement, transactions: [] }, quarter), /No transactions in this period/);
  });
});

it("covers the whole workspace year containing the selected date", () => {
  const leap = { startDate: "2027-03-01", endDate: "2028-02-29" };
  assert.deepEqual(statementRange("year", "2027-02-28", 2), {
    startDate: "2026-03-01", endDate: "2027-02-28",
  });
  assert.deepEqual(statementRange("year", "2027-03-01", 2), leap);
  assert.deepEqual(statementRange("year", "2028-02-29", 2), leap);
  assert.deepEqual(statementRange("year", "2028-03-01", 2), {
    startDate: "2028-03-01", endDate: "2029-02-28",
  });
  assert.deepEqual(statementRange("year", "2028-02-29"), {
    startDate: "2028-01-01", endDate: "2028-12-31",
  });
  assert.equal(statementRange("year", "2027-02-29", 2), null);
  assert.equal(statementRange("year", "9999-03-01", 2), null);
});
