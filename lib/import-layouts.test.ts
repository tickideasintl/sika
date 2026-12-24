import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzeTransactionImport } from "./transaction-import";

const errors = (text: string, mapping?: Parameters<typeof analyzeTransactionImport>[1], currency = "GBP") =>
  analyzeTransactionImport(text, mapping, currency).previewRows.map((row) => row.errors[0] ?? null);
const paid = (text: string, mapping?: Parameters<typeof analyzeTransactionImport>[1], currency = "GBP") =>
  analyzeTransactionImport(text, mapping, currency).validRows.map(
    ({ amount, type, originalCurrency = null, originalAmount = null, feeAmount = null }) =>
      ({ amount, type, originalCurrency, originalAmount, feeAmount }),
  );

// Headings as published by third parties; no real file has been seen.
describe("known file layouts", () => {
  const wise = (...rows: string[]) =>
    ['"TransferWise ID",Date,Amount,Currency,Description,"Running Balance","Exchange To","Payer Name","Payee Name",Merchant,"Total fees","Exchange To Amount"', ...rows].join("\n");

  it("reads a Wise balance statement, where the amount already includes the fee", () => {
    const result = analyzeTransactionImport(wise(
      "TRANSFER-2,10-06-2026,-396.46,GBP,Sent money,3.54,USD,,Shenzhen Supplier,,2.14,500.00",
      "CARD-3,11-06-2026,-9.99,GBP,Card transaction,1.00,,,,Corner Shop,0.00,",
    ), undefined, "GBP");
    assert.equal(result.layout, "Wise balance statement");
    assert.deepEqual(result.validRows.map(({ date, payee, externalId }) => [date, payee, externalId]), [
      ["2026-06-10", "Shenzhen Supplier", "TRANSFER-2"], ["2026-06-11", "Corner Shop", "CARD-3"],
    ]);
    assert.deepEqual([result.validRows[0].amount, result.validRows[0].feeAmount], [396.46, 2.14]);
  });

  it("does not repeat a Wise fee that has its own row", () => {
    const rows = paid(wise(
      "TRANSFER-2,10-06-2026,-394.32,GBP,Sent money,5.68,USD,,Supplier,,2.14,500.00",
      "FEE-TRANSFER-2,10-06-2026,-2.14,GBP,Wise charges,3.54,,,,,0.00,",
    ));
    assert.deepEqual(rows.map((row) => [row.amount, row.feeAmount]), [[394.32, null], [2.14, null]]);
  });

  it("refuses Wise's transaction history, which has no signs", () => {
    assert.throws(
      () => analyzeTransactionImport('ID,Status,Direction,"Created on","Source amount (after fees)","Target amount (after fees)"\n1,COMPLETED,OUT,2026-06-10,394.32,500.00'),
      /transaction history.*download its statement/,
    );
  });

  it("adds a Revolut fee to the amount and leaves out rows that never moved money", () => {
    const text = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
TRANSFER,Current,2026-06-10 09:30:00,2026-06-10 09:31:00,To supplier,-394.32,2.14,GBP,COMPLETED,3.54
TOPUP,Current,2026-06-11 09:30:00,2026-06-11 09:31:00,Top up,100.00,1.50,GBP,COMPLETED,102.04
FEE,Current,2026-06-12 09:30:00,2026-06-12 09:31:00,Plan fee,0.00,3.99,GBP,COMPLETED,98.05
CARD_PAYMENT,Current,2026-06-12 10:00:00,,Shop,-20.00,0.00,GBP,PENDING,
TRANSFER,Current,2026-06-12 10:00:00,2026-06-12 10:00:00,Dollars,-20.00,0.00,USD,COMPLETED,1.00`;
    assert.deepEqual(paid(text).map(({ amount, type }) => [amount, type]), [[396.46, "expense"], [98.5, "income"], [3.99, "expense"]]);
    assert.match(errors(text)[3] ?? "", /Marked PENDING in the file, so no money moved/);
    assert.equal(errors(text)[4], "In USD, not GBP");
  });

  it("checks a Revolut Business row against the file's own total", () => {
    const text = (total: string) => `Date started (UTC),Date completed (UTC),ID,Type,State,Description,Reference,Payer,Orig currency,Orig amount,Payment currency,Amount,Total amount,Exchange rate,Fee,Fee currency,Balance
2026-06-10,2026-06-10,abc,TRANSFER,COMPLETED,Shenzhen Supplier,INV-7,,USD,-500.00,GBP,-394.32,${total},1.268,2.14,GBP,3.54`;
    assert.deepEqual(paid(text("-396.46")), [
      { amount: 396.46, type: "expense", originalCurrency: "USD", originalAmount: 500, feeAmount: 2.14 },
    ]);
    assert.match(errors(text("-394.32"))[0] ?? "", /do not add up to the file’s total/);
    assert.equal(errors(text("-396.46"), undefined, "EUR")[0], "In GBP, not EUR");
  });
});

describe("original currency, amount and fee columns", () => {
  const mapping = { originalCurrency: "Sent in", originalAmount: "Sent", includedFee: "Charge" };
  const file = (...rows: string[]) => ["Date,Amount,Sent in,Sent,Charge", ...rows].join("\n");

  it("follows the rules for payments typed in by hand", () => {
    const text = file(
      "2026-06-10,-396.46,USD,500.00,2.14",
      "2026-06-10,-20.00,GBP,20.00,0.50",
      "2026-06-10,-20.00,,,0.50",
      "2026-06-10,-100.00,JPY,19050,",
      "2026-06-10,-100.00,KWD,41.234,",
    );
    assert.deepEqual(paid(text, mapping).map((row) => [row.originalCurrency, row.originalAmount, row.feeAmount]), [
      ["USD", 500, 2.14], [null, null, null], [null, null, null], ["JPY", 19050, null], ["KWD", 41.234, null],
    ]);
  });

  it("refuses rows that break them, and says why", () => {
    const found = errors(file(
      "2026-06-10,-396.46,USD,,", "2026-06-10,-396.46,,500.00,", "2026-06-10,-396.46,ZZZ,500.00,",
      "2026-06-10,-396.46,JPY,500.50,", "2026-06-10,-396.46,USD,€500.00,", "2026-06-10,-396.46,USD,500.00,400.00",
      '2026-06-10,-396.46,USD,"1.234,56",',
    ), mapping);
    for (const [index, reason] of [
      /both be filled in/, /both be filled in/, /“ZZZ” is not a currency code/, /too many decimal places for JPY/,
      /in EUR, not USD/, /fee must be less/, /could not be read safely/,
    ].entries()) assert.match(found[index] ?? "", reason);
  });

  it("does not guess whether a fee column is inside the amount", () => {
    const result = analyzeTransactionImport("Date,Amount,Fee,Type\n2026-06-10,-10.00,0.50,CARD_PAYMENT", undefined, "GBP");
    assert.deepEqual([result.mappings.includedFee, result.mappings.addedFee], [undefined, undefined]);
    assert.equal(result.validRows[0].amount, 10);
    assert.deepEqual(paid("Date,Amount,Fee\n2026-06-10,-10.00,0.50", { addedFee: "Fee" })[0].amount, 10.5);
    assert.match(errors("Date,Amount,Fee,Fee currency\n2026-06-10,-10.00,0.50,EUR", { addedFee: "Fee" })[0] ?? "", /fee is in EUR/);
    const inDollars = "Date,Amount,Fee (USD)\n2026-06-10,-10.00,0.50";
    assert.match(errors(inDollars, { addedFee: "Fee (USD)" })[0] ?? "", /fee is in USD/);
    assert.equal(analyzeTransactionImport(inDollars, { includedFee: "Fee (USD)" }, "GBP").validRows[0].fee, undefined);
  });
});
