import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeTransactionImport, foreignCurrencyMessage, inferMappings, parseCsvLine } from "./transaction-import";

describe("parseCsvLine", () => {
  it("handles quoted commas", () => {
    assert.deepStrictEqual(
      parseCsvLine('2026-03-01,45.50,expense,"Food, Dining",Lunch'),
      ["2026-03-01", "45.50", "expense", "Food, Dining", "Lunch"],
    );
  });
});

describe("inferMappings", () => {
  it("matches common header aliases", () => {
    assert.deepStrictEqual(
      inferMappings(["Posted Date", "Transaction Amount", "Entry Type", "Group", "Memo"]),
      {
        date: "Posted Date",
        amount: "Transaction Amount",
        type: "Entry Type",
        category: "Group",
        notes: "Memo",
      },
    );
  });
});

describe("analyzeTransactionImport", () => {
  it("returns valid rows and invalid row errors", () => {
    const result = analyzeTransactionImport(`date,amount,type,category,notes,tags
2026-03-01,45.5,expense,Food,Lunch,meal;weekday
not-a-date,-3,expense,Food,Bad row,
2026-03-03,100,giving,Tithe,Sunday,church`);

    assert.strictEqual(result.totalRows, 3);
    assert.strictEqual(result.validRowCount, 2);
    assert.strictEqual(result.invalidRowCount, 1);
    assert.deepStrictEqual(result.validRows[0]?.tags, ["meal", "weekday"]);
    assert.match(result.previewRows[1]?.errors[0] ?? "", /date/);
  });

  it("honors mapping overrides", () => {
    const result = analyzeTransactionImport(`posted,value,entry,bucket
2026-03-01,45.5,expense,Food`, {
      date: "posted",
      amount: "value",
      type: "entry",
      category: "bucket",
    });

    assert.strictEqual(result.validRowCount, 1);
    assert.deepStrictEqual(result.missingRequiredMappings, []);
  });

  it("allows an inferred column to be explicitly unmapped", () => {
    const result = analyzeTransactionImport(`date,amount,debit,description
2026-03-01,-45.5,45.5,Lunch`, {
      amount: null,
    });

    assert.strictEqual(result.validRowCount, 1);
    assert.strictEqual(result.validRows[0]?.amount, 45.5);
    assert.strictEqual(result.validRows[0]?.type, "expense");
  });

  it("infers expense and income from signed amounts without type or category", () => {
    const result = analyzeTransactionImport(`posted date,amount,merchant,description,transaction id
2026-03-01,-45.50,Cafe,Lunch,bank-1
2026-03-02,"£1,200.00",Employer,Salary,bank-2`);

    assert.strictEqual(result.validRowCount, 2);
    assert.deepStrictEqual(
      result.validRows.map(({ amount, type, category, payee, externalId }) => ({
        amount,
        type,
        category,
        payee,
        externalId,
      })),
      [
        { amount: 45.5, type: "expense", category: "Uncategorized", payee: "Cafe", externalId: "bank-1" },
        { amount: 1200, type: "income", category: "Uncategorized", payee: "Employer", externalId: "bank-2" },
      ],
    );
  });

  it("supports separate debit and credit columns", () => {
    const result = analyzeTransactionImport(`date,debit,credit,description
2026-03-01,12.50,,Lunch
2026-03-02,,500.00,Pay
2026-03-03,10.00,10.00,Broken`);

    assert.strictEqual(result.validRowCount, 2);
    assert.deepStrictEqual(
      result.validRows.map(({ amount, type }) => ({ amount, type })),
      [
        { amount: 12.5, type: "expense" },
        { amount: 500, type: "income" },
      ],
    );
    assert.match(result.previewRows[2]?.errors[0] ?? "", /both debit and credit/);
  });
});

describe("CSV currencies and amounts", () => {
  it("refuses rows whose column, amount or heading states another currency", () => {
    const files = {
      column: 'Date,Amount,Currency,Notes\n2026-06-12,-500.00,USD,Supplier',
      code: 'Date,Amount\n2026-06-13,"-US$1,250.50"',
      symbol: "Date,Amount\n2026-06-13,€20.00",
      heading: "Date,Debit (USD),Credit (USD)\n2026-06-13,20.00,",
      pair: "Date,Source amount (after fees),Source currency,Target currency\n2026-06-13,20.00,USD,GBP",
    };
    for (const [name, text] of Object.entries(files)) {
      const mapping = {
        heading: { debit: "Debit (USD)", credit: "Credit (USD)" },
        pair: { amount: "Source amount (after fees)" },
      }[name];
      const result = analyzeTransactionImport(text, mapping, "GBP");
      assert.equal(result.validRowCount, 0, name);
      assert.match(result.previewRows[0].errors[0], /^In (USD|EUR|“US\$”), not GBP$/, name);
      assert.match(foreignCurrencyMessage(result, "GBP") ?? "", /^This file is in .+ cannot be imported here/, name);
    }
  });

  it("keeps the rows that match when a file holds several currencies", () => {
    const result = analyzeTransactionImport(`Date,Amount,Currency
2026-06-12,-500.00,USD
2026-06-13,-20.00,GBP
2026-06-14,-30.00,`, undefined, "GBP");
    assert.deepEqual(result.validRows.map((row) => row.amount), [20, 30]);
    assert.deepEqual(result.foreignCurrencies, [{ currency: "USD", rows: 1 }]);
    assert.equal(result.unstatedCurrencyRows, 1);
    assert.match(foreignCurrencyMessage(result, "GBP") ?? "", /^1 of 3 rows is in USD.+that row will not be imported/);
  });

  it("imports the same file into a workspace in its currency", () => {
    const result = analyzeTransactionImport("Date,Amount,Currency\n2026-06-12,-$500.00,USD", undefined, "USD");
    assert.deepEqual(result.validRows.map(({ amount, type }) => ({ amount, type })), [{ amount: 500, type: "expense" }]);
    assert.equal(result.unstatedCurrencyRows, 0);
    assert.equal(foreignCurrencyMessage(result, "USD"), null);
  });

  it("ignores columns about the original purchase, and reports a file that names no currency", () => {
    const result = analyzeTransactionImport(`Date,Amount,Local amount,Local currency
2026-06-12,-394.21,-500.00,USD`, undefined, "GBP");
    assert.equal(result.validRows[0].amount, 394.21);
    assert.equal(result.unstatedCurrencyRows, 1);
  });

  it("checks the currency column when the heading only says dollars, and trusts a heading that names one", () => {
    const row = (heading: string) => `Date,${heading},Currency\n2026-06-12,-20.00,USD`;
    const dollars = analyzeTransactionImport(row("Amount ($)"), { amount: "Amount ($)" }, "CAD");
    assert.deepEqual(dollars.previewRows[0].errors, ["In USD, not CAD"]);
    const pounds = analyzeTransactionImport(row("Amount (GBP)"), { amount: "Amount (GBP)" }, "GBP");
    assert.equal(pounds.validRows[0].amount, 20);
  });

  it("does not take the currency of the original transaction for that of a billed amount", () => {
    const read = (heading: string) => analyzeTransactionImport(
      `Date,${heading},Transaction currency\n2026-06-12,-C$27.00,USD`, { amount: heading }, "CAD",
    );
    assert.equal(read("Billing amount ($)").validRows[0].amount, 27);
    for (const heading of ["Amount", "Transaction amount"]) {
      assert.deepEqual(read(heading).previewRows[0].errors, ["In USD, not CAD"], heading);
    }
    const debit = analyzeTransactionImport(
      "Date,Debit amount,Transaction currency\n2026-06-12,27.00,USD", { debit: "Debit amount" }, "GBP",
    );
    assert.deepEqual(debit.previewRows[0].errors, ["In USD, not GBP"]);
  });

  it("refuses amounts that could mean something else", () => {
    const result = analyzeTransactionImport(`Date,Amount,Notes
2026-06-14,"-1.234,56",Decimal comma
2026-06-14,1234,56,Decimal comma without quotes
2026-06-14,1,234.56,Thousands without quotes
2026-06-14,1.234,Thousands or thousandths
2026-06-14,12,5,Decimal comma with one digit
2026-06-14,12.50 DR,Money out
2026-06-14,12.50-,Money out`, undefined, "GBP");
    assert.deepEqual(result.validRows.map(({ amount, type }) => ({ amount, type })), [
      { amount: 12.5, type: "expense" },
      { amount: 12.5, type: "expense" },
    ]);
    for (const row of result.previewRows.slice(0, 5)) assert.match(row.errors[0], /could not be read safely/);
    assert.match(result.previewRows[1].errors[0], /“1234,56”/);
  });

  it("still accepts a dash for the unused debit or credit", () => {
    const result = analyzeTransactionImport("date,debit,credit\n2026-03-01,-,500.00", undefined, "GBP");
    assert.deepEqual(result.validRows.map(({ amount, type }) => ({ amount, type })), [{ amount: 500, type: "income" }]);
  });
});
