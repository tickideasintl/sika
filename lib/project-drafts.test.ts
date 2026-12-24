import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plannedPaymentVat } from "./project-drafts";
import { exampleProjects } from "./project-examples.fixture";
import { projectProfit } from "./project-profit";

describe("the VAT a client payment starts with", () => {
  it("follows the sale price, and leaves it unchecked when prices have different rates", () => {
    const project = exampleProjects().tablets;
    const start = () => plannedPaymentVat(project, projectProfit(project), null);
    assert.deepEqual([start().choice, start().basisPoints], ["standard", 2000]);
    project.products.push({ ...project.products[0], id: "zero-rated", vat_mode: "none", vat_rate_basis_points: null });
    assert.equal(start().choice, "unchecked");
  });
});
