import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOWHERE } from "@sika/core/payment-parts";
import type { ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";
import {
  amountProblem,
  creditable,
  creditEffect,
  creditProblem,
  invoiceBooks,
  invoiceFigures,
  invoiceList,
  invoicePlace,
  isRecordedFor,
  previewClientBalance,
  previewInvoice,
  previewSplit,
  partsNote,
  projectWithPayments,
  quarterName,
  takeOffFirst,
  unpaidInvoices,
  vatInvoice,
  vatToRepay,
} from "./invoices";
import { exampleProjects } from "./project-examples.fixture";

const payment = (id: string, amount: number, vat_amount: number | null, date: string): ApiInvoicePayment => ({
  id, type: "income", amount, vat_amount, date, fee_amount: null, payee: "Client", category: "Sales", client_id: null, client_name: null,
  project_id: "p", project_cost_id: null, is_refund: false,
});
const invoice = (change: Partial<ApiInvoice> = {}): ApiInvoice => ({
  id: "i", direction: "sent", project_id: "p", project_name: "Job", cost_id: null, cost_name: null, client_id: null,
  client_name: null, billed_costs_amount: null, party: "Client", number: "1042", issue_date: "2026-11-10", vat_date: "2026-11-10", amount: 14400, vat_amount: 2400,
  credits_invoice_id: null, payments: [], ...change,
});

describe("what a form is about to do", () => {
  const deposit = payment("deposit", 5760, 960, "2026-11-12");
  const startDate = "2026-07-01";

  it("counts a new invoice's VAT less what its payments already count", () => {
    const books = { invoices: [], payments: [deposit], startDate };
    const without = previewInvoice(vatInvoice(invoice()), [], books);
    assert.deepEqual([without.owed, without.left, without.spare], [240000, 1440000, 0]);
    const matched = previewInvoice(vatInvoice(invoice()), ["deposit"], books);
    assert.deepEqual([matched.owed, matched.left], [144000, 864000]);
    const joined = previewInvoice(vatInvoice(invoice()), ["deposit"], { ...books, invoices: [invoice()] });
    assert.equal(joined.owed, -96000, "matching an invoice already recorded");
  });

  it("follows a changed total and keeps the payments on it", () => {
    const saved = invoice({ payments: [{ ...deposit, matched: 5760, counts_here: true }] });
    const next = { ...vatInvoice(saved), vat: 120000 };
    const preview = previewInvoice(next, [], { invoices: [saved], payments: [], startDate });
    assert.equal(preview.owed, -120000);
    assert.equal(preview.vat.get("deposit"), 48000);
  });

  it("says how much of a payment the invoice cannot take, and leaves its VAT unchecked", () => {
    const big = payment("big", 3600, null, "2026-12-01");
    const preview = previewInvoice(vatInvoice(invoice({ amount: 1200, vat_amount: 200 })), ["big"], {
      invoices: [], payments: [big], startDate,
    });
    assert.deepEqual([preview.left, preview.spare, preview.vat.get("big")], [0, 240000, null]);
  });

  it("adds only the payments that fit on the invoice to its project", () => {
    const loose = (id: string, date: string) => ({ ...payment(id, 120, null, date), project_id: null });
    const payments = [loose("later", "2026-12-02"), loose("earlier", "2026-12-01")];
    const preview = previewInvoice(vatInvoice(invoice({ amount: 120, vat_amount: 20 })), ["later", "earlier"], {
      invoices: [], payments, startDate,
    });
    const project = { ...exampleProjects().tablets, payments: [] } as unknown as ApiProject;
    const joined = projectWithPayments(project, preview, payments, { id: "i", place: { ...NOWHERE, projectId: project.id } }, []).payments;
    assert.deepEqual(joined.map(({ id, vat_amount }) => [id, vat_amount]), [["earlier", 20]]);
  });

  it("offers a payment the unpaid invoices of its own project and cost, oldest first", () => {
    const rows = [
      invoice({ id: "new", issue_date: "2026-12-01" }), invoice({ id: "old" }), invoice({ id: "cost", direction: "received", cost_id: "c" }),
      invoice({ id: "paid", amount: 5760, payments: [{ ...deposit, matched: 5760, counts_here: true }] }), invoice({ id: "other", project_id: "q" }),
    ];
    const ids = unpaidInvoices(rows, { projectId: "p", direction: "sent", costId: null }).map((row) => row.invoice.id);
    assert.deepEqual(ids, ["old", "new"]);
    assert.equal(invoiceBooks(rows).payments.length, 1);
  });

  it("names a quarter, with both years when it crosses one", () => {
    assert.equal(quarterName({ end: "2026-12-31" }), "October to December 2026");
    assert.equal(quarterName({ end: "2027-01-31" }), "November 2026 to January 2027");
  });
});

describe("credit notes and splits on the screens", () => {
  const credit = (change: Partial<ApiInvoice> = {}) =>
    invoice({ id: "c", number: "CN-7", credits_invoice_id: "i", amount: 1440, vat_amount: 240, issue_date: "2026-12-20", vat_date: "2026-12-20", ...change });

  it("name invoices and credit notes apart", () => {
    const [one, two, note] = [invoice(), invoice({ number: "1043" }), credit()];
    assert.equal(invoiceList([one, two]), "invoices 1042 and 1043");
    assert.equal(invoiceList([note]), "credit note CN-7");
    assert.equal(invoiceList([one, two, note]), "invoices 1042 and 1043 and credit note CN-7");
    assert.deepEqual(
      [[one], [one, two], [note], [one, note]].map(takeOffFirst),
      ["the invoice", "the invoices", "the credit note", "them"].map((what) => `Take it off ${what} first`),
    );
  });

  it("say why a credit note does not fit its invoice", () => {
    const most = creditable(invoice(), [invoice(), credit()]);
    assert.deepEqual(most, { amount: 1296000, vat: 216000 });
    assert.equal(creditProblem({ amount: 1296000, vat: 216000 }, most), null);
    assert.match(creditProblem({ amount: 1296001, vat: 0 }, most)!.text, /most left to credit is £12,960\.00/);
    assert.match(creditProblem({ amount: 300000, vat: 216001 }, most)!.text, /The most left is £2,160\.00/);
    assert.match(creditProblem({ amount: 1200000, vat: 0 }, most)!.text, /at least £1,200\.00 of this has to be VAT/);
    assert.match(creditProblem({ amount: 1, vat: 0 }, { amount: 0, vat: 0 })!.text, /already cover this invoice in full/);
    assert.deepEqual(creditable(invoice(), [invoice(), credit()], "c"), { amount: 1440000, vat: 240000 });
  });

  it("show money that has to go back on both", () => {
    const paid = invoice({ payments: [{ ...payment("p", 14400, 2400, "2026-12-01"), matched: 14400, counts_here: true }] });
    const rows = [paid, credit()];
    assert.deepEqual(rows.map((row) => invoiceFigures(row, rows).refundDue), [144000, 144000]);
    const open = [invoice(), credit()];
    assert.deepEqual(open.map((row) => invoiceFigures(row, open).refundDue), [0, 0]);
  });

  it("warn about VAT reclaimed on a bill unpaid after six months, for the unpaid part only", () => {
    const bill = (change: Partial<ApiInvoice> = {}) => invoice({
      id: "b", direction: "received", amount: 420, vat_amount: 70, issue_date: "2026-06-24", vat_date: "2026-06-24", ...change,
    });
    const at = (row: ApiInvoice, today: string, others: ApiInvoice[] = []) => vatToRepay(row, [row, ...others], today);
    assert.deepEqual([at(bill(), "2026-12-24"), at(bill(), "2026-12-25")], [0, 7000]);
    const monthEnd = bill({ issue_date: "2026-08-31", vat_date: "2026-08-31" });
    assert.deepEqual([at(monthEnd, "2027-02-28"), at(monthEnd, "2027-03-01")], [0, 7000], "February has no 31st");
    const part = { ...payment("p", 210, 35, "2026-07-01"), type: "expense" as const, matched: 210, counts_here: true };
    assert.equal(at(bill({ payments: [part] }), "2027-01-10"), 3500);
    assert.equal(at(bill({ payments: [{ ...part, amount: 420, matched: 420, counts_here: true }] }), "2027-01-10"), 0);
    assert.equal(at(bill(), "2027-01-10", [credit({ direction: "received", credits_invoice_id: "b", amount: 420, vat_amount: 70 })]), 0);
    const mixed = bill({ amount: 120, vat_amount: 16, payments: [{ ...part, amount: 100, matched: 100, counts_here: true }] });
    const noVat = credit({ direction: "received", credits_invoice_id: "b", amount: 19, vat_amount: 0 });
    assert.equal(at(mixed, "2027-01-10", [noVat]), 16, "£1 of £101 is unpaid, so a hundred and first of the £16");
    assert.equal(at(bill({ vat_date: "2027-02-01" }), "2027-01-10"), 0, "not reclaimed yet");
    assert.equal(at(bill({ vat_amount: 0 }), "2027-01-10"), 0);
    assert.equal(at(bill({ direction: "sent" }), "2027-01-10"), 0);
  });

  it("split a new payment between invoices, filling in what nobody typed", () => {
    const invoices = [invoice({ amount: 120, vat_amount: 20 }), invoice({ id: "z", number: "1043", amount: 120, vat_amount: 0 })];
    const read = (...rows: Parameters<typeof previewSplit>[1]) => {
      const { matched, vat, spare } = previewSplit(payment("new", 120, null, "2026-11-01"), rows, invoices);
      return [Object.fromEntries(matched), vat, spare];
    };
    assert.deepEqual(read({ invoiceId: "i" }), [{ i: 12000 }, 2000, 0]);
    assert.deepEqual(read({ invoiceId: "i", amount: 6000 }), [{ i: 6000 }, null, 6000]);
    assert.deepEqual(read({ invoiceId: "i", amount: 6000 }, { invoiceId: "z" }), [{ i: 6000, z: 6000 }, 1000, 0]);
    assert.deepEqual(read({ invoiceId: "i" }, { invoiceId: "z", amount: 9000 }), [{ z: 9000, i: 3000 }, 500, 0]);
    assert.deepEqual(read({ invoiceId: "i", amount: 99999 })[0], { i: 12000 });
  });

  it("give only the VAT in what was on no invoice before", () => {
    const paid = payment("part", 120, null, "2026-11-01");
    const forClient = invoice({
      id: "c", project_id: null, client_id: "juno", number: "1044", amount: 60, vat_amount: 10,
      payments: [{ ...paid, matched: 60, counts_here: true }],
    });
    for (const [vat_amount, vat] of [[0, 0], [5, 500]]) {
      const { matched, vat: added, spare } = previewSplit(paid, [{ invoiceId: "i" }], [forClient, invoice({ amount: 60, vat_amount })]);
      assert.deepEqual([matched.get("i"), added, spare], [6000, vat, 0]);
    }
  });

  it("start with a payment only when it is recorded for the same cost", () => {
    const bill = invoice({ direction: "received", cost_id: "packaging" });
    const paid = (project_id: string | null, project_cost_id: string | null) => ({ project_id, project_cost_id });
    assert.equal(isRecordedFor(paid("p", "packaging"), bill), true);
    assert.equal(isRecordedFor(paid("p", "printing"), bill), false);
    assert.equal(isRecordedFor(paid("p", null), invoice()), true);
    assert.equal(isRecordedFor(paid(null, null), invoice({ project_id: null })), false);
  });

  it("say when a typed amount does not fit", () => {
    assert.equal(amountProblem(undefined, 0), undefined);
    assert.equal(amountProblem("60", 6000), undefined);
    assert.equal(amountProblem("70", 6000), "The most that fits is £60.00.");
    for (const typed of ["", "0", "-5", "abc"]) assert.equal(amountProblem(typed, 0), "Enter an amount.");
    assert.equal(amountProblem("5", 0), "There is nothing left to put on it.");
  });
});

describe("what a credit note does to its client's total", () => {
  const refund = payment("refund", 10, null, "2026-12-12");
  const saved = invoice({ amount: 24, vat_amount: 4, credits_invoice_id: "i", billed_costs_amount: 24, payments: [{ ...refund, matched: 10, counts_here: true }] });
  const client = { expected_recovery: 180, received: 90, credited: 0, refunded: 0 };
  const owed = ({ now, next }: ReturnType<typeof previewClientBalance>) => [now.outstanding, next.outstanding];

  it("counts a new one, and a saved one only once", () => {
    assert.deepEqual(owed(previewClientBalance(client, null, creditEffect(saved))), [90, 76]);
    const after = { ...client, credited: 24, refunded: 10 };
    assert.deepEqual(owed(previewClientBalance(after, creditEffect(saved), creditEffect(saved))), [76, 76]);
    assert.deepEqual(owed(previewClientBalance(after, creditEffect(saved), { amount: 24, billedCosts: 0, refunds: [] })), [76, 90]);
  });
});

describe("what each part of a payment will be for", () => {
  const menus = invoice({ id: "menus", project_name: "Cafe menus", amount: 1700, vat_amount: 0 });
  const costs = invoice({ id: "costs", number: "1043", project_id: null, project_name: null, client_id: "juno", client_name: "Juno Cafe", amount: 200, vat_amount: 0 });
  const target = (row: ApiInvoice) => ({ id: row.id, place: invoicePlace(row), name: row.project_name ?? row.client_name });
  const loose = { ...payment("paid", 1900, null, "2026-12-01"), project_id: null };
  const note = (row: ApiInvoice, invoices: ApiInvoice[], paid: ApiInvoicePayment = loose) =>
    partsNote(paid, previewInvoice(vatInvoice(row), [paid.id], { invoices, payments: [paid], startDate: "2026-07-01" }), target(row), invoices);

  it("names both, whichever invoice comes first, and says what is for no project or client yet", () => {
    assert.equal(
      note(menus, [menus, costs]),
      "The payment of £1,900.00 then counts as £1,700.00 for Cafe menus and £200.00 for no project or client yet. Match the rest to its own invoice when you have one.",
    );
    const both = "The payment of £1,900.00 then counts as £1,700.00 for Cafe menus and £200.00 for Juno Cafe.";
    const on = (row: ApiInvoice, matched: number) => ({ ...row, payments: [{ ...loose, matched, counts_here: true }] });
    assert.equal(note(costs, [on(menus, 1700), costs]), both);
    assert.equal(note(menus, [menus, on(costs, 200)]), both);
    assert.equal(note(menus, [menus], { ...loose, client_id: "juno", client_name: "Juno Cafe" }), both, "a payment tagged to the client");
  });

  it("says nothing when all of it is for one thing", () => {
    assert.equal(note(menus, [menus], { ...loose, project_id: "p" }), null);
    assert.equal(note(menus, [menus], { ...loose, amount: 1700 }), null);
  });

  it("keeps a part where it is when it was left alone on purpose", () => {
    const left = { ...menus, payments: [{ ...loose, matched: 1700, counts_here: false }] };
    assert.equal(note(costs, [left, costs]), "The payment of £1,900.00 then counts as £1,700.00 for no project or client yet and £200.00 for Juno Cafe. Match the rest to its own invoice when you have one.");
  });
});
