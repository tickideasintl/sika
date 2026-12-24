import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApiProject } from "@/types";
import { cost, exampleProjects, payment, product } from "./project-examples.fixture";
import { projectProfit, splitPrice, UNSORTED_COST_ID } from "./project-profit";

const pounds = (pence: number) => pence / 100;
const included = { vat_mode: "included", vat_rate_basis_points: 2000 } as const;
const noVat = { vat_mode: "none", vat_rate_basis_points: null } as const;
const hdmi = () => exampleProjects().hdmi;
const row = (project: ApiProject, name: string) => {
  const found = projectProfit(project).groups.flatMap(({ rows }) => rows).find((item) => item.cost.name === name);
  assert.ok(found, name);
  return found;
};
const partners = (project: ApiProject) =>
  Object.fromEntries(projectProfit(project).partners.map((partner) => [partner.cost.name.split(" ")[0], partner]));

/** The bank, less what is owed either way, less HMRC's part, has to be the profit. */
function assertTiesTogether(project: ApiProject) {
  const r = projectProfit(project);
  assert.equal(r.inTheBank + r.due.gross - r.cost.left.gross - r.vatForHmrc, r.expectedProfit, project.name);
  assert.equal(r.receivedLessSpent + r.due.net - r.cost.left.net, r.expectedProfit, project.name);
  assert.equal(r.expectedSale - r.cost.expected, r.expectedProfit, project.name);
}

describe("project profit", () => {
  it("gives the approved figures for every project in the mockup", () => {
    const figures = Object.entries(exampleProjects()).map(([key, project]) => {
      const r = projectProfit(project);
      return [key, r.priced, ...[
        r.expectedSale, r.cost.plan.net, r.cost.expected, r.expectedProfit, r.due.gross, r.cost.left.gross,
        r.receivedLessSpent, r.vatForHmrc,
      ].map(pounds)];
    });
    assert.deepEqual(figures, [
      ["hdmi", true, 12000, 8702, 8824.4, 3175.6, 8640, 7334.4, 1956, 870],
      ["cdn", true, 1400, 920, 920, 480, 840, 75, -145, 120],
      ["tablets", true, 5560, 5216, 5722, -162, 3336, 0, -2942, 90],
      ["website", true, 3200, 1258, 1258, 1942, 1920, 610, 952, 620.4],
      ["chargers", true, 2450, 1540, 1540, 910, 2940, 1540, 0, 490],
      ["plugs", false, 0, 682, 682, -682, 0, 640, -42, 0],
      ["signage", true, 3840, 2805, 2791.5, 1048.5, 0, 0, 1048.5, 672],
      ["router", true, 1500, 500, 500, 1000, 480, 0, 600, 200],
    ]);
  });

  it("ties the bank to the profit, whatever state a project is in", () => {
    for (const project of Object.values(exampleProjects())) {
      for (const status of ["active", "finished", "cancelled"] as const) assertTiesTogether({ ...project, status });
      assertTiesTogether({ ...project, payments: [] });
      assertTiesTogether({ ...project, payments: project.payments.map((paid) => ({ ...paid, cost_id: null })) });
      assertTiesTogether({ ...project, payments: project.payments.map((paid) => ({ ...paid, vat_amount: null })) });
    }
  });

  it("works the example through row by row", () => {
    const project = hdmi();
    const rows = projectProfit(project).groups.flatMap((group) => group.rows).map(({ cost: { name }, plan, paid, left, expected }) =>
      [name, ...[plan.net, paid.net, left.net, expected].map(pounds)]);
    assert.deepEqual(rows, [
      ["Factory samples", 250, 280, 0, 280],
      ["HDMI TV stick", 5500, 1730, 3850, 5580],
      ["Air freight", 700, 0, 700, 700],
      ["Import duty and VAT", 220, 0, 220, 220],
      ["Ama Owusu", 888, 200, 673.6, 873.6],
      ["Kwame Boateng", 600, 600, 0, 600],
      ["Esi Mensah", 194, 0, 186.8, 186.8],
      ["Safety testing", 350, 0, 350, 350],
      ["Barcode labels", 0, 34, 0, 34],
    ]);
    const r = projectProfit(project);
    assert.equal(pounds(r.plannedProfit), 3298);
    assert.equal(r.margin?.toFixed(1), "26.5");
    assert.deepEqual([r.vatSoFar, r.vatToCome, r.vatForHmrc].map(pounds), [784, 86, 870]);
    assert.deepEqual([r.received.vat, r.due.vat, r.cost.paid.vat, r.cost.left.vat].map(pounds), [960, 1440, 176, 1354]);
    assert.deepEqual(r.unit && {
      ...r.unit, price: r.unit.price.gross, floor: [r.unit.floor.net, r.unit.floor.gross],
    }, {
      quantity: 500, price: 2880, supplier: 1116, other: 537, shares: 112, profit: 635, breakEven: 210, floor: [1653, 1984],
    });
  });

  describe("partners", () => {
    it("owes a share only once the project is finished and the client has paid in full", () => {
      const project = hdmi();
      const { Ama, Esi } = partners(project);
      assert.deepEqual([Ama.leftFixed, Ama.leftShare, Esi.leftShare].map(pounds), [300, 373.6, 186.8]);
      assert.equal(projectProfit(project).sharesDue, false);
      assert.equal(projectProfit({ ...project, status: "finished" }).sharesDue, false, "the client still owes money");
      const paid = [...project.payments, payment("income", 8640, 1440, "2026-12-20", "Brightwater Hotels")];
      assert.equal(projectProfit({ ...project, payments: paid }).sharesDue, false, "the project is still active");
      const settled = projectProfit({ ...project, payments: paid, status: "finished" });
      assert.equal(settled.sharesDue, true);
      assert.equal(pounds(settled.expectedProfit), 3175.6);
      assert.deepEqual(settled.partners.map(({ share }) => pounds(share)), [373.6, 0, 186.8]);
    });

    it("follows a price that was reduced", () => {
      const project = hdmi();
      project.products[0].unit_price = 18;
      const r = projectProfit(project);
      assert.deepEqual([r.agreed.net, r.profitBeforeShares, r.expectedProfit].map(pounds), [9000, 736, 625.6]);
      assert.deepEqual(r.partners.map(({ fixed, share }) => [fixed, share].map(pounds)), [[500, 73.6], [600, 0], [0, 36.8]]);
    });

    it("shares no loss and still owes the fixed amounts", () => {
      const project = hdmi();
      project.products[0].unit_price = 15;
      const r = projectProfit(project);
      assert.deepEqual([r.profitBeforeShares, r.expectedProfit, r.shares].map(pounds), [-764, -764, 0]);
      const { Ama, Kwame, Esi } = partners(project);
      assert.deepEqual([Ama.agreed, Ama.left.net, Kwame.agreed, Esi.agreed].map(pounds), [500, 300, 600, 0]);
    });

    it("says when a partner was paid ahead", () => {
      const { Yaw } = partners(exampleProjects().tablets);
      assert.deepEqual([Yaw.agreed, Yaw.paid.net, Yaw.ahead, Yaw.left.net].map(pounds), [150, 200, 50, 0]);
    });

    it("works a share out before VAT, then adds it for a partner who charges it", () => {
      const project = hdmi();
      const esi = project.costs.find(({ name }) => name === "Esi Mensah")!;
      Object.assign(esi, { vat_mode: "included", vat_rate_basis_points: 2000 });
      const { Esi } = partners(project);
      assert.deepEqual([Esi.share, Esi.left.net, Esi.left.vat, Esi.left.gross].map(pounds), [186.8, 186.8, 37.36, 224.16]);
      assert.equal(pounds(projectProfit(project).expectedProfit), 3175.6);
      assertTiesTogether(project);
    });
  });

  describe("VAT", () => {
    it("keeps the example's profit unless the price already included it", () => {
      const project = hdmi();
      Object.assign(project.products[0], included);
      const r = projectProfit(project);
      assert.deepEqual([r.unit!.price.net, r.expectedProfit].map(pounds), [20, 1475.6]);
    });

    it("gives the same profit when import VAT is postponed", () => {
      const project = hdmi();
      const duty = project.costs.find(({ name }) => name === "Import duty and VAT")!;
      Object.assign(duty, { planned_amount: 220, planned_vat_amount: null, ...noVat });
      const r = projectProfit(project);
      assert.deepEqual([r.expectedProfit, r.cost.left.gross].map(pounds), [3175.6, 7334.4 - 1284]);
    });

    it("gives the right profit while a deposit's VAT is unchecked", () => {
      const project = hdmi();
      project.payments.find(({ type }) => type === "income")!.vat_amount = null;
      const r = projectProfit(project);
      assert.deepEqual([r.expectedProfit, r.due.gross, r.due.vat].map(pounds), [3175.6, 8640, 2400]);
    });

    it("rounds a line once, not per unit", () => {
      const r = projectProfit({
        status: "active", costs: [], payments: [], products: [product("Label", 3, 0.333), product("Tag", 7, 0.0101)],
      });
      assert.deepEqual([r.agreed.net, r.agreed.vat], [100 + 7, 20 + 1]);
    });

    it("splits a bill that is part VAT", () => {
      assert.deepEqual(
        splitPrice(150400, { vat_mode: "amount", vat_rate_basis_points: null, planned_vat_amount: 1284 }),
        { net: 22000, vat: 128400, gross: 150400 },
      );
    });
  });

  describe("prices in another currency", () => {
    const supplied = (...payments: ApiProject["payments"]) => {
      const line = cost("production", "Order", 6875, { planned_currency: "USD", planned_rate: 0.8 });
      return row({ ...hdmi(), costs: [line], payments: payments.map((paid) => ({ ...paid, cost_id: line.id })) }, "Order");
    };

    it("takes dollars from dollars, so a bad rate shows at once", () => {
      const deposit = payment("expense", 1730, 0, "2026-11-16", "Supplier", {
        original_currency: "USD", original_amount: 2062.5, fee_amount: 11.25,
      });
      const { left, expected, original, fees } = supplied(deposit);
      assert.deepEqual([left.net, expected, fees].map(pounds), [3850, 5580, 11.25]);
      assert.deepEqual(original, { currency: "USD", planned: 68_750_000, paid: 20_625_000 });
    });

    it("converts a payment entered in pounds at the planned rate, without its import VAT", () => {
      assert.equal(pounds(supplied(payment("expense", 1650, 0, "2026-11-16", "Supplier")).left.net), 3850);
      const importVat = payment("expense", 56, 56, "2026-11-16", "Courier");
      assert.equal(supplied(importVat).original?.paid, 0, "it is not $70 for the supplier");
      assert.equal(pounds(supplied(importVat).left.net), 5500);
    });

    it("does not mistake euros for dollars", () => {
      const euros = payment("expense", 800, 0, "2026-11-16", "Supplier", { original_currency: "EUR", original_amount: 930 });
      assert.equal(supplied(euros).original?.paid, 10_000_000, "£800.00 at $1.25");
    });

    it("gives back a refund in dollars", () => {
      const sent = payment("expense", 1600, 0, "2026-11-16", "Supplier", { original_currency: "USD", original_amount: 2000 });
      const back = payment("income", 371, 0, "2026-11-20", "Supplier", { original_currency: "USD", original_amount: 500 });
      const { paid, left } = supplied(sent, back);
      assert.deepEqual([paid.net, left.net].map(pounds), [1229, 4300]);
    });
  });

  it("counts a refund against its cost, and other income as the client paying", () => {
    const project = hdmi();
    const samples = project.costs[0];
    project.payments.push(payment("income", 80, 0, "2026-12-02", "Lantern Bay Electronics", { cost_id: samples.id }));
    const r = projectProfit(project);
    assert.equal(pounds(row(project, "Factory samples").paid.net), 200);
    assert.equal(pounds(r.received.gross), 5760);
    // Partners share the £80 that came back.
    assert.equal(pounds(r.expectedProfit), 3175.6 + 80 * 0.85);
    assertTiesTogether(project);
  });

  it("never loses spending whose cost was deleted", () => {
    const project = hdmi();
    project.costs = project.costs.filter(({ name }) => name !== "Barcode labels");
    const r = projectProfit(project);
    assert.equal(pounds(r.expectedProfit), 3175.6);
    const other = r.groups.find(({ id }) => id === "other")!;
    assert.deepEqual(other.rows.at(-1)!.cost.id, UNSORTED_COST_ID);
  });

  it("expects nothing more from a cancelled project", () => {
    const r = projectProfit({ ...hdmi(), status: "cancelled" });
    assert.deepEqual([r.due.gross, r.cost.left.gross, r.expectedProfit].map(pounds), [0, 0, 1956]);
    assert.deepEqual([r.sharesDue, r.unit, r.shares], [false, null, 0]);
  });

  it("does not count an overpayment as money owed back", () => {
    const project = exampleProjects().router;
    project.payments.push(payment("income", 600, 100, "2026-12-01", "Palmgrove Media"));
    const r = projectProfit(project);
    assert.deepEqual([r.due.gross, r.expectedSale].map(pounds), [0, 1600]);
  });

  it("says when no quantity covers the costs", () => {
    const project = exampleProjects().tablets;
    project.products[0].unit_price = 100;
    assert.equal(projectProfit(project).unit?.breakEven, null);
  });
});
