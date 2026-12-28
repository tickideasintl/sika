import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_STATEMENT_FILE_SIZE, previewDebtStatementFile } from "@/lib/debt-statement-upload";

function pdfFile(lines: string[]) {
  const stream = lines.length
    ? `BT /F1 12 Tf 50 700 Td 14 TL ${lines.map((line) => `(${line}) Tj T*`).join(" ")} ET`
    : "";
  // Map the synthetic font's ligature slot to U+0000, as in some statement PDFs.
  const cmap = `begincmap
1 begincodespacerange
<00> <FF>
endcodespacerange
1 beginbfrange
<20> <7D> <0020>
endbfrange
1 beginbfchar
<7E> <0000>
endbfchar
endcmap`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const startXref = pdf.length;
  pdf += `xref\n0 7\n0000000000 65535 f \n${offsets.map((offset) => `${offset} 00000 n \n`).join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  return new File([pdf], "statement.pdf", { type: "application/pdf" });
}

describe("debt statement upload preview", () => {
  it("extracts text from a PDF without changing balances or inventing missing fields", async () => {
    const result = await previewDebtStatementFile(pdfFile([
      "Statement period: 4 Jul - 3 Aug 2026",
      "Previous balance: GBP 150.00",
      "New balance: GBP 178.00",
    ]));
    assert.equal(result.confidence, "high");
    assert.equal(result.fields.periodEnd, "2026-08-03");
    assert.equal(result.fields.openingBalance, 150);
    assert.equal(result.fields.closingBalance, 178);
    assert.ok(result.missing.includes("dueDate"));
  });

  it("directs no-text PDFs to manual entry", async () => {
    await assert.rejects(previewDebtStatementFile(pdfFile([])), /selectable text.*manually/i);
  });

  it("rejects unsupported, mislabeled, oversized and multi-period uploads", async () => {
    await assert.rejects(previewDebtStatementFile(new File(["content"], "statement.xlsx")), /PDF, CSV or text/);
    await assert.rejects(previewDebtStatementFile(new File(["content"], "statement.pdf")), /do not match/);
    await assert.rejects(previewDebtStatementFile(new File([new Uint8Array(MAX_STATEMENT_FILE_SIZE + 1)], "statement.txt")), { status: 413 });
    await assert.rejects(previewDebtStatementFile(new File([
      "Billing period: 4 Jul – 3 Aug 2026\nBilling period: 4 Aug – 3 Sep 2026",
    ], "statement.txt")), /just one billing period/);
  });
});

describe("debt statement currency", () => {
  const upload = (text: string, currency: string) => previewDebtStatementFile(new File([text], "statement.txt"), currency);
  const statement = (balance: string, extra = "") =>
    `Statement date: 28 October 2026\n${extra}Previous balance: ${balance}\nMinimum payment: 25.00`;

  it("refuses a statement that names another currency", async () => {
    for (const text of [
      statement("1,000.00", "Currency: USD\n"),
      statement("1,000.00", "All amounts are shown in US dollars.\n"),
      statement("$1,000.00"),
      statement("USD 1,000.00"),
      statement("1,000.00 EUR"),
      "Statement date: 28 October 2026\nNew balance (USD): 1,000.00",
      "statement_date,currency,opening_balance,closing_balance\n2026-10-28,USD,1000.00,1200.00",
    ]) {
      await assert.rejects(upload(text, "GBP"), /This statement is in .+, but this workspace is in GBP/, text);
    }
    await assert.rejects(upload(statement("£1,000.00"), "USD"), /in GBP, but this workspace is in USD/);
    for (const text of ["New balance (£): 1,000.00", "Previous balance:\n£1,000.00", "Previous balance\n£1,000.00", "New balance (£):\n1,000.00"]) {
      await assert.rejects(upload(text, "USD"), /in GBP, but this workspace is in USD/, text);
    }
  });

  it("accepts purchases made abroad on a statement in the home currency", async () => {
    const preview = await upload(`${statement("£1,000.00")}
12 Oct 2026 AMAZON.COM USD 25.00 @ 1.27 £19.69
Currency conversion fee: £2.00
Amounts in euros are converted at our exchange rate`, "GBP");
    assert.equal(preview.fields.openingBalance, 1000);
    assert.deepEqual(preview.currency, { foreign: null, stated: true });
  });

  it("says when the statement names no currency", async () => {
    assert.deepEqual((await upload(statement("1,000.00"), "GBP")).currency, { foreign: null, stated: false });
  });

  it("leaves out a balance grouped with spaces or apostrophes instead of reading its first digits", async () => {
    for (const balance of ["1 234.56", "1'234.56", "1.234,56"]) {
      assert.equal((await upload(statement(balance), "GBP")).fields.openingBalance, undefined, balance);
    }
  });
});

it("accepts unmapped ligatures in the small print of a PDF", async () => {
  const result = await previewDebtStatementFile(pdfFile([
    "Statement period: 4 Jul - 3 Aug 2026",
    "Previous balance: GBP 150.00",
    "New balance: GBP 178.00",
    "registered of~ce in the ~rst billing period",
  ]));
  assert.equal(result.fields.closingBalance, 178);
});

it("skips damaged PDF fields without joining digits or reaching past an unreadable line", async () => {
  const { fields } = await previewDebtStatementFile(pdfFile([
    "Opening balance: GBP 1~50.00",
    "New balance", "GBP 178.00~", "GBP 999.00",
    "Fees~ charged: GBP 5.00",
    "Interest charged: GBP 2.00",
  ]));
  assert.deepEqual(fields, { interestCharged: 2 });
});

it("still refuses NULs in text and CSV uploads", async () => {
  for (const name of ["statement.txt", "statement.csv"]) {
    await assert.rejects(previewDebtStatementFile(new File(["Opening balance: GBP 150.00\nregistered of\0ce"], name)), /readable statement/);
  }
});

describe("PDF interest figures with unmapped glyphs", () => {
  const commercial = [
    "Barclaycard Commercial",
    "Statement period: 4 Jul - 3 Aug 2026",
    "Previous balance: GBP 1200.00",
    "Total of charges and adjustments: GBP 20.00",
    "New balance: GBP 1220.00",
    "Balance Value Monthly Rate Estimated Interest",
    "PURCHASE 1220.00 2.00% 24.40",
    "03 Aug 2026 PURCHASE *FINANCE CHARGE* 20.00",
  ];

  it("does not turn next month's estimate into a charge, credit or APR after a damaged heading", async () => {
    const preview = await previewDebtStatementFile(pdfFile(commercial.map((line) =>
      line.replace("Estimated", "Es~mated"))));
    assert.deepEqual(preview.aprs, []);
    assert.deepEqual(preview.interestBreakdown, []);
    assert.equal(preview.fields.credits, undefined);
    assert.ok(preview.fields.interestCharged == null || preview.fields.interestCharged === 20);
    assert.ok(preview.fields.feesCharged == null || preview.fields.feesCharged === 0);
  });

  it("does not guess the order of interest and balance columns", async () => {
    const preview = await previewDebtStatementFile(pdfFile([
      "Previous balance: GBP 1200.00",
      "Interest char~ged | APR | Balance subject to interest",
      "Purchases | GBP 20.00 | 24.90% | GBP 1200.00",
    ]));
    assert.deepEqual(preview.interestBreakdown, []);
    assert.deepEqual(preview.aprs, []);
  });

  it("never moves missing interest to fees or reports a partial sum of finance charges", async () => {
    for (const rows of [
      ["03 Aug 2026 PURCHASE *FIN~ANCE CHARGE* 20.00"],
      ["02 Aug 2026 PURCHASE *FINANCE CHARGE* 16.~87", "03 Aug 2026 CASH *FINANCE CHARGE* 3.13"],
      ["Interest charged: GBP 20.0~0"],
      ["Interest char~ged: GBP 20.00"],
      ["Purchases | 24.90% | GBP 1000.00 | GBP 16.~87", "Cash | 15.00% | GBP 200.00 | GBP 3.13"],
    ]) {
      const { fields, interestBreakdown } = await previewDebtStatementFile(pdfFile([
        ...commercial.slice(0, 5), ...rows,
      ]));
      assert.equal(fields.interestCharged, undefined);
      assert.equal(fields.feesCharged, undefined);
      assert.equal(fields.credits, undefined);
      assert.deepEqual(interestBreakdown, []);
    }
  });
});
