import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  analyzeCamt053Import,
  analyzeOfxImport,
  analyzeQifImport,
} from "./structured-transaction-import";
import { detectTransactionImportFormat } from "./transaction-import";

describe("structured transaction imports", () => {
  it("reads XML and SGML-style OFX/QFX transactions", () => {
    const result = analyzeOfxImport(`OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260801120000.000[-5:EST]<TRNAMT>-12.50<FITID>bank-1<NAME>Corner &amp; Cafe<MEMO>Lunch</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260802<TRNAMT>1200.00<FITID>bank-2<NAME>Employer</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`);

    assert.equal(result.validRowCount, 2);
    assert.deepEqual(
      result.validRows.map(({ date, amount, type, payee, notes, externalId }) => ({
        date,
        amount,
        type,
        payee,
        notes,
        externalId,
      })),
      [
        {
          date: "2026-08-01",
          amount: 12.5,
          type: "expense",
          payee: "Corner & Cafe",
          notes: "Lunch",
          externalId: "bank-1",
        },
        {
          date: "2026-08-02",
          amount: 1200,
          type: "income",
          payee: "Employer",
          notes: null,
          externalId: "bank-2",
        },
      ],
    );
  });

  it("reads QIF records and reports invalid rows", () => {
    const result = analyzeQifImport(`!Type:Bank
D8/3/2026
T-24.99
PSupermarket
MGroceries
Nqif-1
^
Dnot-a-date
T10.00
PBroken
^`, "GBP", "month");

    assert.equal(result.totalRows, 2);
    assert.equal(result.validRowCount, 1);
    assert.equal(result.invalidRowCount, 1);
    assert.deepEqual(result.validRows[0], {
      lineNumber: 1,
      amount: 24.99,
      date: "2026-08-03",
      type: "expense",
      status: "cleared",
      category: "Uncategorized",
      payee: "Supermarket",
      notes: "Groceries",
      tags: [],
      externalId: "qif-1",
      receiptStorageId: null,
    });
  });

  it("reads namespaced CAMT.053 debit and credit entries", () => {
    const result = analyzeCamt053Import(`<?xml version="1.0"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt><Stmt>
    <Ntry><Amt Ccy="GBP">9.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-08-04</Dt></BookgDt><AcctSvcrRef>camt-1</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Bakery</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Breakfast</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
    <Ntry><Amt Ccy="GBP">500</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><DtTm>2026-08-05T09:30:00Z</DtTm></BookgDt><NtryRef>camt-2</NtryRef><NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Client Ltd</Nm></Dbtr></RltdPties></TxDtls></NtryDtls></Ntry>
  </Stmt></BkToCstmrStmt>
</Document>`);

    assert.equal(result.validRowCount, 2);
    assert.deepEqual(
      result.validRows.map(({ date, amount, type, payee, externalId }) => ({
        date,
        amount,
        type,
        payee,
        externalId,
      })),
      [
        { date: "2026-08-04", amount: 9.75, type: "expense", payee: "Bakery", externalId: "camt-1" },
        { date: "2026-08-05", amount: 500, type: "income", payee: "Client Ltd", externalId: "camt-2" },
      ],
    );
  });

  it("detects supported formats without trusting MIME types", () => {
    assert.equal(detectTransactionImportFormat("statement.QFX", ""), "ofx");
    assert.equal(detectTransactionImportFormat("statement.qif", ""), "qif");
    assert.equal(detectTransactionImportFormat("statement.xml", "<Document />"), "camt053");
    assert.equal(detectTransactionImportFormat("statement.csv", "date,amount"), "csv");
  });
});

describe("structured import currencies and amounts", () => {
  const ofx = (body: string) => `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>${body}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const row = (amount: string, extra = "") =>
    `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260610<TRNAMT>${amount}<FITID>${amount}${extra}<NAME>Supplier</STMTTRN>`;

  it("refuses an OFX statement in another currency and accepts it where it belongs", () => {
    const text = ofx(`<CURDEF>USD<BANKTRANLIST>${row("-500.00")}`);
    const refused = analyzeOfxImport(text, "GBP");
    assert.equal(refused.validRowCount, 0);
    assert.deepEqual(refused.previewRows[0].errors, ["In USD, not GBP"]);
    const accepted = analyzeOfxImport(text, "USD");
    assert.equal(accepted.validRows[0].amount, 500);
    assert.equal(accepted.unstatedCurrencyRows, 0);
  });

  it("finds a currency written on the line after its tag", () => {
    const result = analyzeOfxImport(ofx(`<CURDEF>\n  USD\n</CURDEF><BANKTRANLIST>${row("-500.00")}`), "GBP");
    assert.deepEqual(result.foreignCurrencies, [{ currency: "USD", rows: 1 }]);
  });

  it("tells a transaction's own currency from the one it was converted from, and keeps statements apart", () => {
    const symbol = (tag: string) => `<${tag}><CURRATE>1.25<CURSYM>USD</${tag}>`;
    const text = ofx(`<CURDEF>GBP<BANKTRANLIST>${row("-1.00", symbol("ORIGCURRENCY"))}${row("-2.00", symbol("CURRENCY"))}`)
      + ofx(`<BANKTRANLIST>${row("-3.00")}`)
      + ofx(`<CURDEF>EUR<BANKTRANLIST>${row("-4.00")}`);
    const result = analyzeOfxImport(text, "GBP");
    assert.deepEqual(result.validRows.map((item) => item.amount), [1, 3]);
    assert.deepEqual(result.foreignCurrencies, [{ currency: "USD", rows: 1 }, { currency: "EUR", rows: 1 }]);
    assert.equal(result.unstatedCurrencyRows, 1);
  });

  it("refuses an OFX decimal comma instead of reading it a hundred times too large", () => {
    const result = analyzeOfxImport(ofx(`<CURDEF>GBP<BANKTRANLIST>${row("-12,50")}${row("-1,234.56")}`), "GBP");
    assert.match(result.previewRows[0].errors[0], /could not be read safely/);
    assert.deepEqual(result.validRows.map((item) => item.amount), [1234.56]);
  });

  it("refuses CAMT.053 entries by their own currency, or the account's when they have none", () => {
    const entry = (amount: string) =>
      `<Ntry>${amount}<CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-06-11</Dt></BookgDt></Ntry>`;
    const camt = (account: string, ...amounts: string[]) =>
      `<Document><BkToCstmrStmt><Stmt><Acct>${account}</Acct>${amounts.map(entry).join("")}</Stmt></BkToCstmrStmt></Document>`;
    const mixed = analyzeCamt053Import(camt("<Ccy>GBP</Ccy>", '<Amt Ccy="USD">500.00</Amt>', '<Amt Ccy="GBP">20.00</Amt>'), "GBP");
    assert.deepEqual(mixed.validRows.map((item) => item.amount), [20]);
    assert.deepEqual(mixed.previewRows[0].errors, ["In USD, not GBP"]);
    assert.equal(analyzeCamt053Import(camt("<Ccy>USD</Ccy>", "<Amt>500.00</Amt>"), "GBP").validRowCount, 0);
    assert.equal(analyzeCamt053Import(camt("", "<Amt>500.00</Amt>"), "GBP").unstatedCurrencyRows, 1);
  });

  it("reports that QIF names no currency, and refuses one written beside an amount", () => {
    const qif = (amount: string) => `!Type:Bank\nD6/15/2026\nT${amount}\nPSupplier\n^`;
    assert.equal(analyzeQifImport(qif("-500.00"), "GBP").unstatedCurrencyRows, 1);
    assert.equal(analyzeQifImport(qif("-$500.00"), "GBP").validRowCount, 0);
    assert.equal(analyzeQifImport(qif("-1.234,56"), "GBP").validRowCount, 0);
  });
});
