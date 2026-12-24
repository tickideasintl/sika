import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";
import { invoiceBooks, previewInvoice, projectWithPayments, quarterName, unpaidInvoices, vatInvoice } from "./invoices";
import { exampleProjects } from "./project-examples.fixture";

const payment = (id: string, amount: number, vat_amount: number | null, date: string): ApiInvoicePayment => ({
  id, type: "income", amount, vat_amount, date, fee_amount: null, payee: "Client", category: "Sales", client_name: null,
  project_id: "p", project_cost_id: null,
});
const invoice = (change: Partial<ApiInvoice> = {}): ApiInvoice => ({
  id: "i", direction: "sent", project_id: "p", project_name: "Job", cost_id: null, cost_name: null, client_id: null,
  party: "Client", number: "1042", issue_date: "2026-11-10", vat_date: "2026-11-10", amount: 14400, vat_amount: 2400,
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
