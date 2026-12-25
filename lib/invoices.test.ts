import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";
import {
  amountProblem,
  clientTotalNote,
  creditable,
  creditEffect,
  creditProblem,
  invoiceBooks,
  invoiceFigures,
  invoiceList,
  previewClientBalance,
  previewInvoice,
  previewSplit,
  projectWithPayments,
  quarterName,
  takeOffFirst,
  unpaidInvoices,
  vatInvoice,
  vatToRepay,
} from "./invoices";
import { exampleProjects } from "./project-examples.fixture";

const payment = (id: string, amount: number, vat_amount: number | null, date: string): ApiInvoicePayment => ({
  id, type: "income", amount, vat_amount, date, fee_amount: null, payee: "Client", category: "Sales", client_name: null,
  project_id: "p", project_cost_id: null,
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
    const saved = invoice({ payments: [{ ...deposit, matched: 5760 }] });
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
    const joined = projectWithPayments(project, preview, payments, null).payments;
    assert.deepEqual(joined.map(({ id, vat_amount }) => [id, vat_amount]), [["earlier", 20]]);
  });

  it("offers a payment the unpaid invoices of its own project and cost, oldest first", () => {
    const rows = [
      invoice({ id: "new", issue_date: "2026-12-01" }), invoice({ id: "old" }), invoice({ id: "cost", direction: "received", cost_id: "c" }),
      invoice({ id: "paid", amount: 5760, payments: [{ ...deposit, matched: 5760 }] }), invoice({ id: "other", project_id: "q" }),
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
    const paid = invoice({ payments: [{ ...payment("p", 14400, 2400, "2026-12-01"), matched: 14400 }] });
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
    const part = { ...payment("p", 210, 35, "2026-07-01"), type: "expense" as const, matched: 210 };
    assert.equal(at(bill({ payments: [part] }), "2027-01-10"), 3500);
    assert.equal(at(bill({ payments: [{ ...part, amount: 420, matched: 420 }] }), "2027-01-10"), 0);
    assert.equal(at(bill(), "2027-01-10", [credit({ direction: "received", credits_invoice_id: "b", amount: 420, vat_amount: 70 })]), 0);
    const mixed = bill({ amount: 120, vat_amount: 16, payments: [{ ...part, amount: 100, matched: 100 }] });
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
  const saved = invoice({ amount: 24, vat_amount: 4, credits_invoice_id: "i", billed_costs_amount: 24, payments: [{ ...refund, matched: 10 }] });
  const client = { expected_recovery: 180, received: 90, credited: 0, refunded: 0 };
  const owed = ({ now, next }: ReturnType<typeof previewClientBalance>) => [now.outstanding, next.outstanding];

  it("counts a new one, and a saved one only once", () => {
    assert.deepEqual(owed(previewClientBalance(client, null, creditEffect(saved))), [90, 76]);
    const after = { ...client, credited: 24, refunded: 10 };
    assert.deepEqual(owed(previewClientBalance(after, creditEffect(saved), creditEffect(saved))), [76, 76]);
    assert.deepEqual(owed(previewClientBalance(after, creditEffect(saved), { amount: 24, billedCosts: 0, refunds: [] })), [76, 90]);
  });
});

describe("whether a payment counts in what a client has paid back", () => {
  const tagged = { project_id: null, client_name: "Juno Cafe" };
  const onProject = { project_id: "p", client_name: null };
  const project = { direction: "sent" as const, projectName: "Cafe menus", clientName: null };
  const billed = { direction: "sent" as const, projectName: null, clientName: "Juno Cafe" };

  it("says the whole of a client's payment joins the project", () => {
    assert.match(clientTotalNote(project, [onProject, tagged])!, /tagged to Juno Cafe joins Cafe menus as a whole.*paid you back/);
    assert.match(clientTotalNote({ ...project, direction: "received" }, [tagged])!, /still owe you back/);
    assert.match(
      clientTotalNote(project, [tagged, { project_id: null, client_name: "Elm Studio" }, tagged])!,
      /payments tagged to Juno Cafe and Elm Studio join Cafe menus as a whole, so none of that money counts/,
    );
    assert.equal(clientTotalNote(project, [onProject, { project_id: null, client_name: null }]), null);
  });

  it("says a payment on a project does not count for a client's invoice", () => {
    assert.match(clientTotalNote(billed, [tagged, onProject])!, /does not count in what Juno Cafe has paid you back/);
    assert.equal(clientTotalNote(billed, [tagged]), null);
    assert.equal(clientTotalNote({ ...billed, direction: "received" }, [onProject]), null);
    assert.equal(clientTotalNote({ ...billed, clientName: null }, [onProject]), null);
  });
});
