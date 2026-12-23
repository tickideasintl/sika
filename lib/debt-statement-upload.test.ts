import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_STATEMENT_FILE_SIZE, previewDebtStatementFile } from "@/lib/debt-statement-upload";

function pdfFile(lines: string[]) {
  const stream = lines.length
    ? `BT /F1 12 Tf 50 700 Td 14 TL ${lines.map((line) => `(${line}) Tj T*`).join(" ")} ET`
    : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const startXref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${offset} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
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
