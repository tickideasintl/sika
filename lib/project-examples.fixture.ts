import type { ApiProject, ApiProjectCost, ApiProjectPayment, ApiProjectProduct } from "@/types";

/**
 * The eight projects in the approved mockup. Every name and number is made up.
 * Payments are oldest first, as they were made.
 */
const plus = { vat_mode: "plus", vat_rate_basis_points: 2000 } as const;
const included = { vat_mode: "included", vat_rate_basis_points: 2000 } as const;
const zeroRated = { vat_mode: "plus", vat_rate_basis_points: 0 } as const;
const dollars = { planned_currency: "USD", planned_rate: 0.8 } as const;

let nextId = 0;
const id = () => `example-${++nextId}`;

export function product(
  name: string,
  quantity: number,
  unit_price: number | null,
  vat: Partial<ApiProjectProduct> = plus,
): ApiProjectProduct {
  return { id: id(), name, quantity, unit_price, vat_mode: "none", vat_rate_basis_points: null, ...vat };
}

export function cost(
  group: ApiProjectCost["group"],
  name: string,
  planned_amount: number,
  rest: Partial<ApiProjectCost> = {},
): ApiProjectCost {
  return {
    id: id(), group, name, planned_amount, product_id: null, planned_currency: null, planned_rate: null,
    vat_mode: "none", vat_rate_basis_points: null, planned_vat_amount: null, share_basis_points: 0,
    is_final: false, ...rest,
  };
}

export function payment(
  type: "income" | "expense",
  amount: number,
  vat_amount: number | null,
  date: string,
  payee: string,
  rest: Partial<ApiProjectPayment> = {},
): ApiProjectPayment {
  return {
    id: id(), type, cost_id: null, amount, vat_amount, date, payee, original_currency: null, original_amount: null,
    whole_amount: amount, own_amount: amount, fee_amount: null, vat_settlement: false, category: type === "income" ? "Sales" : "Project costs", notes: null,
    status: "cleared", is_refund: false, ...rest,
  };
}

const usd = (original_amount: number) => ({ original_currency: "USD", original_amount });

function project(
  name: string,
  client_name: string | null,
  products: ApiProjectProduct[],
  lines: [ApiProjectCost, ...ApiProjectPayment[]][],
  income: ApiProjectPayment[],
  status: ApiProject["status"] = "active",
): ApiProject {
  return {
    id: id(), name, client_id: client_name, client_name, status, notes: null, products,
    costs: lines.map(([line]) => line),
    payments: [...lines.flatMap(([line, ...paid]) => paid.map((row) => ({ ...row, cost_id: line.id }))), ...income]
      .sort((left, right) => left.date.localeCompare(right.date)),
  };
}

export function exampleProjects() {
  const stick = product("HDMI TV stick", 500, 24);
  const licence = product("CDN licence", 400, 3.5);
  const tablet = product("Tablet with stand", 40, 166.8, included);
  const website = product("Website, designed and built", 1, 3200);
  const charger = product("USB-C charger", 250, 9.8);
  const plug = product("Smart plug", 100, null);
  const screen = product("Signage screen", 12, 320);
  const update = product("Firmware update", 1, 1500);
  return {
    hdmi: project("HDMI TV stick", "Brightwater Hotels", [stick], [
      [cost("samples", "Factory samples", 250, { is_final: true }),
        payment("expense", 280, 0, "2026-10-06", "Lantern Bay Electronics", usd(336)),
        payment("expense", 56, 56, "2026-10-08", "Swiftline Couriers", { notes: "Import VAT on the samples" })],
      [cost("production", stick.name, 13.75, { product_id: stick.id, ...dollars }),
        payment("expense", 1730, 0, "2026-11-16", "Lantern Bay Electronics", { ...usd(2062.5), fee_amount: 11.25 })],
      [cost("shipping", "Air freight", 700, zeroRated)],
      [cost("shipping", "Import duty and VAT", 1504, { vat_mode: "amount", planned_vat_amount: 1284 })],
      [cost("partners", "Ama Owusu", 500, { share_basis_points: 1000 }),
        payment("expense", 200, 0, "2026-12-01", "Ama Owusu")],
      [cost("partners", "Kwame Boateng", 600, plus),
        payment("expense", 720, 120, "2026-11-02", "Kwame Boateng")],
      [cost("partners", "Esi Mensah", 0, { share_basis_points: 500 })],
      [cost("other", "Safety testing", 420, included)],
      [cost("other", "Barcode labels", 0), payment("expense", 34, 0, "2026-11-20", "Print shop")],
    ], [payment("income", 5760, 960, "2026-11-12", "Brightwater Hotels")]),
    cdn: project("CDN supply", "Palmgrove Media", [licence], [
      [cost("production", licence.name, 2, { product_id: licence.id, ...plus }),
        payment("expense", 960, 160, "2026-12-03", "Northfold Networks")],
      [cost("other", "Setup and support", 120), payment("expense", 45, 0, "2026-12-09", "Tom Adeyemi")],
    ], [payment("income", 840, 140, "2026-12-10", "Palmgrove Media")]),
    tablets: project("Point-of-sale tablets", "Kelham & Sons", [tablet], [
      [cost("production", tablet.name, 118, { product_id: tablet.id, ...plus }),
        payment("expense", 5664, 944, "2026-10-20", "Harrow Devices")],
      [cost("shipping", "Courier and duty", 260, { is_final: true }),
        payment("expense", 412, 0, "2026-11-04", "Swiftline Couriers")],
      [cost("other", "Replacement screens", 0, plus), payment("expense", 468, 78, "2026-11-25", "Harrow Devices")],
      [cost("partners", "Yaw Darko", 150, { share_basis_points: 2000 }),
        payment("expense", 200, 0, "2026-11-18", "Yaw Darko")],
    ], [payment("income", 3336, 556, "2026-10-22", "Kelham & Sons")]),
    website: project("Website rebuild", "Kelham & Sons", [website], [
      [cost("partners", "Esi Mensah", 1100), payment("expense", 550, 0, "2026-12-14", "Esi Mensah")],
      [cost("other", "Hosting, first year", 98, plus), payment("expense", 117.6, 19.6, "2026-11-30", "Harbour Hosting")],
      [cost("other", "Photography", 60)],
    ], [payment("income", 1920, 320, "2026-11-27", "Kelham & Sons")]),
    chargers: project(
      "Branded USB-C chargers for the spring conference and partner welcome packs", null, [charger], [
        [cost("samples", "Samples", 60)],
        [cost("production", charger.name, 6.5, { product_id: charger.id, ...dollars })],
        [cost("shipping", "Sea freight", 180, zeroRated)],
      ], []),
    plugs: project("Smart plugs", "Brightwater Hotels", [plug], [
      [cost("samples", "Samples", 42), payment("expense", 42, 0, "2026-12-15", "Lantern Bay Electronics")],
      [cost("production", plug.name, 8, { product_id: plug.id, ...dollars })],
    ], []),
    signage: project("Lobby signage screens", "Brightwater Hotels", [screen], [
      [cost("production", screen.name, 187.5, { product_id: screen.id, is_final: true, ...dollars }),
        payment("expense", 1800, 0, "2026-07-08", "Lantern Bay Electronics", usd(2250))],
      [cost("shipping", "Freight", 210, { is_final: true, ...zeroRated }),
        payment("expense", 195, 0, "2026-07-30", "Sky Lane Freight")],
      [cost("other", "Installation", 480, { is_final: true, ...plus }),
        payment("expense", 576, 96, "2026-08-11", "Dale Fitters")],
      [cost("partners", "Ama Owusu", 200, { share_basis_points: 1000 }),
        payment("expense", 316.5, 0, "2026-08-24", "Ama Owusu")],
    ], [payment("income", 4608, 768, "2026-08-20", "Brightwater Hotels")], "finished"),
    router: project("Router firmware update", "Palmgrove Media", [update], [
      [cost("partners", "Kwame Boateng", 500, plus), payment("expense", 600, 100, "2026-09-18", "Kwame Boateng")],
    ], [payment("income", 1320, 220, "2026-09-15", "Palmgrove Media")], "finished"),
  };
}
