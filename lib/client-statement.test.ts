import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildClientStatement,
  buildStatementFilename,
  formatBillingDay,
  formatStatementCurrency,
  renderClientStatementPdf,
  sanitizePdfText,
  statementChargeForOccurrence,
  type ClientStatementRawEntry,
} from "./client-statement";

test("all-time statement computes chronological running balance and reconciles totals", () => {
  const entries: ClientStatementRawEntry[] = [
    {
      id: "p1",
      date: "2026-07-05",
      description: "Bank transfer",
      category: "Other Income",
      kind: "payment",
      fronted: 0,
      charge: 0,
      payment: 500,
    },
    {
      id: "c1",
      date: "2026-06-01",
      description: "NORTHRIDG - CAR",
      category: "Transport",
      kind: "recurring_charge",
      fronted: 402.3,
      charge: 402.3,
      payment: 0,
    },
    {
      id: "c2",
      date: "2026-06-14",
      description: "CLOSE BROS - VAN",
      category: "Transport",
      kind: "recurring_charge",
      fronted: 276.94,
      charge: 276.94,
      payment: 0,
    },
    {
      id: "e1",
      date: "2026-07-05",
      description: "MOT & tyres",
      category: "Transport",
      kind: "tagged_expense",
      fronted: 120,
      charge: 120,
      payment: 0,
    },
  ];

  const statement = buildClientStatement({
    client: { name: "Emmanuel Emeka Ogbata", contactEmail: null, notes: null },
    workspaceName: "Personal",
    currency: "GBP",
    generatedAt: "2026-12-23",
    services: [
      {
        name: "NORTHRIDG - CAR",
        amount: 402.3,
        dayOfMonth: 1,
        rebillMode: "at_cost",
        expectedPerCycle: 402.3,
      },
    ],
    entries,
  });

  assert.equal(statement.openingBalance, 0);
  assert.equal(statement.totalFronted, 799.24);
  assert.equal(statement.totalExpected, 799.24);
  assert.equal(statement.totalReceived, 500);
  assert.equal(statement.closingBalance, 299.24);
  assert.equal(statement.outstanding, 299.24);
  assert.equal(statement.credit, 0);

  // On 2026-07-05, tagged expense sorts before payment so balance reflects charge first.
  assert.deepEqual(
    statement.rows.map((r) => [r.id, r.runningBalance]),
    [
      ["c1", 402.3],
      ["c2", 679.24],
      ["e1", 799.24],
      ["p1", 299.24],
    ],
  );
});

test("date-filtered statement carries prior entries into openingBalance", () => {
  const statement = buildClientStatement({
    client: { name: "Alex", contactEmail: "alex@example.com", notes: null },
    workspaceName: "Personal",
    currency: "GBP",
    generatedAt: "2026-12-23",
    from: "2026-07-01",
    to: "2026-07-31",
    services: [],
    entries: [
      {
        id: "before-1",
        date: "2026-06-01",
        description: "June charge",
        category: "Transport",
        kind: "tagged_expense",
        fronted: 400,
        charge: 400,
        payment: 0,
      },
      {
        id: "before-2",
        date: "2026-06-15",
        description: "June partial payment",
        category: "Other Income",
        kind: "payment",
        fronted: 0,
        charge: 0,
        payment: 150,
      },
      {
        id: "in-1",
        date: "2026-07-01",
        description: "July charge",
        category: "Transport",
        kind: "tagged_expense",
        fronted: 200,
        charge: 200,
        payment: 0,
      },
      {
        id: "in-2",
        date: "2026-07-20",
        description: "July payment",
        category: "Other Income",
        kind: "payment",
        fronted: 0,
        charge: 0,
        payment: 300,
      },
      {
        id: "after-1",
        date: "2026-08-01",
        description: "August charge",
        category: "Transport",
        kind: "tagged_expense",
        fronted: 999,
        charge: 999,
        payment: 0,
      },
    ],
  });

  assert.equal(statement.openingBalance, 250);
  assert.equal(statement.totalExpected, 200);
  assert.equal(statement.totalReceived, 300);
  assert.equal(statement.closingBalance, 150);
  assert.equal(statement.outstanding, 150);
  assert.deepEqual(
    statement.rows.map((r) => [r.id, r.runningBalance]),
    [
      ["in-1", 450],
      ["in-2", 150],
    ],
  );
});

test("statementChargeForOccurrence follows rebill modes", () => {
  assert.equal(statementChargeForOccurrence("at_cost", 402.3, null), 402.3);
  assert.equal(statementChargeForOccurrence("fixed", 100, 120), 120);
  assert.equal(statementChargeForOccurrence("bundled", 100, null), 0);
  assert.equal(statementChargeForOccurrence("none", 100, null), 0);
});

test("WinAnsi sanitization and filename slugging handle non-ASCII text safely", () => {
  assert.equal(sanitizePdfText("Paid £500 — thanks 🎉"), "Paid £500 — thanks");
  assert.equal(formatStatementCurrency(1250.5, "NGN").includes("NGN"), true);
  assert.equal(
    buildStatementFilename("Emmanuel Emeka Ogbata", "2026-12-23"),
    "emmanuel-emeka-ogbata-statement-2026-12-23.pdf",
  );
  assert.equal(buildStatementFilename("!!!", "2026-12-23"), "person-statement-2026-12-23.pdf");
});

test("formatBillingDay renders clear ordinal billing days", () => {
  assert.equal(formatBillingDay(1), "1st of month");
  assert.equal(formatBillingDay(2), "2nd of month");
  assert.equal(formatBillingDay(3), "3rd of month");
  assert.equal(formatBillingDay(11), "11th of month");
  assert.equal(formatBillingDay(12), "12th of month");
  assert.equal(formatBillingDay(13), "13th of month");
  assert.equal(formatBillingDay(14), "14th of month");
  assert.equal(formatBillingDay(21), "21st of month");
  assert.equal(formatBillingDay(22), "22nd of month");
  assert.equal(formatBillingDay(23), "23rd of month");
  assert.equal(formatBillingDay(0), "-");
});

test("renderClientStatementPdf outputs a valid multi-page PDF for long ledgers", async () => {
  const entries: ClientStatementRawEntry[] = Array.from({ length: 65 }, (_, i) => ({
    id: `row-${String(i).padStart(3, "0")}`,
    date: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
    description: i % 3 === 0 ? "Payment received ₦500" : `NORTHRIDG - CAR month ${i + 1}`,
    category: i % 3 === 0 ? "Other Income" : "Transport",
    kind: i % 3 === 0 ? "payment" : "recurring_charge",
    fronted: i % 3 === 0 ? 0 : 402.3,
    charge: i % 3 === 0 ? 0 : 402.3,
    payment: i % 3 === 0 ? 500 : 0,
  }));

  const statement = buildClientStatement({
    client: { name: "Emmanuel Emeka Ogbata", contactEmail: "emmanuel@example.com", notes: null },
    workspaceName: "Personal",
    currency: "GBP",
    generatedAt: "2026-12-23",
    services: [
      {
        name: "NORTHRIDG - CAR",
        amount: 402.3,
        dayOfMonth: 1,
        rebillMode: "at_cost",
        expectedPerCycle: 402.3,
      },
      {
        name: "CLOSE BROS - VAN",
        amount: 276.94,
        dayOfMonth: 14,
        rebillMode: "at_cost",
        expectedPerCycle: 276.94,
      },
    ],
    entries,
  });

  const pdfBytes = await renderClientStatementPdf(statement);
  assert.ok(pdfBytes.byteLength > 1000);
  const header = Buffer.from(pdfBytes.subarray(0, 5)).toString("ascii");
  assert.equal(header, "%PDF-");

  const loaded = await PDFDocument.load(pdfBytes);
  assert.ok(loaded.getPageCount() >= 2, `expected multi-page PDF, got ${loaded.getPageCount()}`);
});
