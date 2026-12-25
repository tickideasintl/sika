import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import {
  buildClientStatement,
  buildStatementFilename,
  formatBillingDay,
  formatStatementCurrency,
  renderClientStatementPdf,
  sanitizePdfText,
  type ClientStatementRawEntry,
} from "./client-statement";
import { billFor, type RebillMode } from "./rebill";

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

test("the charge for an occurrence follows rebill modes", () => {
  const charge = (rebillMode: RebillMode, amountPaid: number, rebillAmount: number | null) =>
    billFor({ rebillMode, amountPaid, rebillAmount }).total;
  assert.equal(charge("at_cost", 402.3, null), 402.3);
  assert.equal(charge("fixed", 100, 120), 120);
  assert.equal(charge("bundled", 100, null), 0);
  assert.equal(charge("none", 100, null), 0);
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

/** Every piece of text drawn on a statement, in order. */
function drawnText(pdf: Uint8Array): string[] {
  const source = Buffer.from(pdf);
  const text: string[] = [];
  for (let at = source.indexOf("stream\n"); at >= 0; at = source.indexOf("stream\n", at + 1)) {
    let content: string;
    try {
      content = inflateSync(source.subarray(at + 7)).toString("latin1");
    } catch {
      continue;
    }
    for (const [, hex] of content.matchAll(/<([0-9A-F]+)> Tj/g)) text.push(Buffer.from(hex, "hex").toString("latin1"));
  }
  return text;
}

const NOT_AN_INVOICE = "This is a statement of account, not a VAT invoice.";

test("a statement shows the VAT in each charge, and says it is not a VAT invoice", async () => {
  const charge = { category: "Travel", kind: "tagged_expense" as const, payment: 0 };
  const render = async (vatOn: boolean, vat: [ticket: number | null, hosting: number | null]) => {
    const statement = buildClientStatement({
      client: { name: "Brightwater Hotels", contactEmail: null, notes: null },
      workspaceName: "Studio", currency: "GBP", generatedAt: "2026-12-24", vatOn,
      services: [
        {
          name: "Software", amount: 12, dayOfMonth: 1, rebillMode: "at_cost", expectedPerCycle: null,
          vat: { vatMode: vat[0] === null ? null : "plus", vatRateBasisPoints: vat[0] === null ? null : 2000 },
        },
      ],
      entries: [
        { ...charge, id: "1", date: "2026-11-01", description: "Train", fronted: 100, charge: vat[0] === null ? 100 : 120, vat: vat[0] },
        { ...charge, id: "2", date: "2026-11-02", description: "Hosting", fronted: 50, charge: 50, vat: vat[1] },
        { ...charge, id: "3", date: "2026-11-03", description: "Older cost", fronted: 30, charge: 30, vat: null },
        {
          ...charge, id: "4", date: "2026-11-20", description: "Bank transfer", kind: "payment",
          fronted: 0, charge: 0, payment: vat[0] === null ? 180 : 200,
        },
      ],
    });
    return { statement, text: drawnText(await renderClientStatementPdf(statement)) };
  };

  const chosen = await render(true, [20, 0]);
  assert.deepEqual([chosen.statement.totalExpected, chosen.statement.totalVat, chosen.statement.outstanding], [200, 20, 0]);
  for (const line of [NOT_AN_INVOICE, "VAT in it", "No VAT", "Includes £20.00 VAT", "At cost + VAT", "Cost + VAT"]) {
    assert.ok(chosen.text.includes(line), line);
  }

  const undecided = await render(true, [null, null]);
  assert.ok(undecided.text.includes(NOT_AN_INVOICE));
  const off = await render(false, [null, null]);
  assert.deepEqual(off.text, undecided.text.filter((line) => line !== NOT_AN_INVOICE));
  assert.ok(off.text.includes("At cost"));
  assert.equal(off.text.some((line) => line.includes("VAT")), false);
});

test("a statement follows a credit note and its refund to the balance", async () => {
  const line = { category: null, fronted: 0, charge: 0, payment: 0 };
  const cost = { ...line, id: "1", date: "2026-11-01", description: "Train", kind: "tagged_expense" as const, fronted: 150, charge: 180, vat: 30 };
  const credit = {
    ...line, id: "2", date: "2026-12-10", description: "Credit note CN-1", note: "invoice 1", kind: "credit_note" as const, credit: 24, vat: 4,
  };
  const paid = (payment: number) => ({ ...line, id: "3", date: "2026-11-20", description: "Bank transfer", kind: "payment" as const, payment });
  const render = async (entries: ClientStatementRawEntry[], range: { from?: string; to?: string } = {}) => {
    const statement = buildClientStatement({
      client: { name: "Brightwater Hotels", contactEmail: null, notes: null },
      workspaceName: "Studio", currency: "GBP", generatedAt: "2026-12-24", vatOn: true, services: [], entries, ...range,
    });
    return { statement, text: drawnText(await renderClientStatementPdf(statement)) };
  };
  const has = (text: string[], wanted: string[]) => {
    for (const item of wanted) assert.ok(text.includes(item), `${item} in ${text.join(" | ")}`);
  };

  const owing = await render([cost, credit, paid(90)]);
  has(owing.text, [
    "CHARGED LESS CREDIT NOTES", "£180.00 less £24.00, with £26.00 VAT", "OUTSTANDING BALANCE",
    "Credit note CN-1 (invoice 1)", "10 Dec 2026", "-£24.00", "-£4.00", "£66.00", "£156.00",
  ]);

  const ahead = await render([cost, credit, paid(180)]);
  has(ahead.text, ["WE OWE YOU", "£24.00", "Paid ahead, after credit notes"]);

  const refund = { ...line, id: "4", date: "2026-12-12", description: "Refund for credit note CN-1", kind: "refund" as const, refund: 10 };
  const back = await render([cost, credit, paid(180), refund]);
  has(back.text, ["RECEIVED LESS REFUNDS", "£180.00 less £10.00 of refunds", "-£10.00", "£14.00"]);
  assert.deepEqual([back.statement.closingBalance, back.statement.owedBack], [-14, 14]);

  const part = await render([
    cost,
    { ...credit, credit: 10, vat: null, note: "£10.00 of £24.00, invoice 1" },
    { ...refund, refund: 6, note: "£6.00 of £20.00 paid back" },
  ]);
  assert.ok(part.text.includes("VAT in it"));
  has(part.text, [
    "Credit note CN-1", "£10.00 of £24.00, invoice 1", "Refund for credit note CN-1", "£6.00 of £20.00 paid back", "£176.00",
  ]);
  const many = await render(Array.from({ length: 60 }, (_, index) => (
    { ...refund, id: `refund-${index}`, refund: 6, note: `£6.00 of £${100 + index}.00 paid back` }
  )).concat(cost as never));
  for (let index = 0; index < 60; index += 1) has(many.text, [`£6.00 of £${100 + index}.00 paid back`]);

  const after = await render([cost, credit, paid(180)], { from: "2026-12-11" });
  assert.deepEqual([after.statement.openingBalance, after.statement.owedBack, after.statement.rows.length], [-24, 24, 0]);
  has(after.text, ["WE OWE YOU"]);
  const retainer = await render([cost, credit, paid(680)]);
  has(retainer.text, ["CREDIT BALANCE", "£524.00", "£24.00 of it from credit notes"]);
});
