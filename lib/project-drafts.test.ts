import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plannedInvoiceVat, plannedPaymentVat } from "./project-drafts";
import { exampleProjects } from "./project-examples.fixture";
import { projectProfit } from "./project-profit";
import { draftVat } from "./vat";

describe("the VAT a client payment starts with", () => {
  it("follows the sale price, and leaves it unchecked when prices have different rates", () => {
    const project = exampleProjects().tablets;
    const start = () => plannedPaymentVat(project, projectProfit(project), null);
    assert.deepEqual([start().choice, start().basisPoints], ["standard", 2000]);
    project.products.push({ ...project.products[0], id: "zero-rated", vat_mode: "none", vat_rate_basis_points: null });
    assert.equal(start().choice, "unchecked");
  });
});

describe("the VAT an invoice to the client starts with", () => {
  it("follows the agreed rate, and asks when rates differ and it is not for the whole sale", () => {
    const { tablets } = exampleProjects();
    const [product] = tablets.products;
    const start = (products: typeof tablets.products, total: string) => {
      const project = { ...tablets, products };
      const draft = plannedInvoiceVat(project, projectProfit(project), null, total);
      return { ...draft, vat: draftVat(draft, { amount: total }) };
    };
    const at = (id: string, rate: number | null) => ({
      ...product, id, quantity: 1, unit_price: 100, vat_mode: rate ? "plus" as const : "none" as const, vat_rate_basis_points: rate,
    });
    assert.deepEqual(start([at("reduced", 500)], "105.00").vat, { vatAmount: 5, vatSettlement: false });
    assert.equal(start([at("zero", null)], "100.00").choice, "none");
    const mixed = [at("standard", 2000), at("reduced", 500)];
    assert.deepEqual([start(mixed, "225.00").choice, start(mixed, "225.00").own], ["own", "25.00"]);
    assert.ok("error" in start(mixed, "120.00").vat, "it has to be entered");
  });
});
