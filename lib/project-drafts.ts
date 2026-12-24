import { fitsDecimals, originalCurrencyDecimals } from "@sika/core/foreign-payment";
import type { ProjectProfit } from "@/lib/project-profit";
import { UNCHECKED_VAT, type VatDraft } from "@/lib/vat";
import type { ApiProject, ApiProjectCost, ApiProjectProduct, ProjectCostGroup, ProjectVatMode } from "@/types";

/**
 * What the project forms hold while someone types, and what they send. The
 * preview in each form runs the real arithmetic on the same values.
 */
export interface PriceDraft {
  amount: string;
  /** Null for the workspace currency. */
  currency: string | null;
  /** How much of that currency one unit of the workspace currency buys, as people quote it. */
  rate: string;
  vatMode: ProjectVatMode;
  /** A percentage. */
  vatRate: string;
  /** The VAT inside a bill that is part VAT. */
  vatAmount: string;
}

export const emptyPrice = (vatMode: ProjectVatMode = "none"): PriceDraft =>
  ({ amount: "", currency: null, rate: "", vatMode, vatRate: "20", vatAmount: "" });

export type DraftErrors = Record<string, string>;
type Checked<Body> = { body: Body; errors?: undefined } | { body?: undefined; errors: DraftErrors };

const has = (value: string) => value.trim() !== "";
const isRated = (mode: ProjectVatMode) => mode === "plus" || mode === "included";

export function savedPrice(
  row: Pick<ApiProjectCost, "vat_mode" | "vat_rate_basis_points">
    & Partial<Pick<ApiProjectCost, "planned_currency" | "planned_rate" | "planned_vat_amount">>,
  amount: number | null,
): PriceDraft {
  return {
    amount: amount == null ? "" : String(amount),
    currency: row.planned_currency ?? null,
    rate: row.planned_rate ? String(Number((1 / row.planned_rate).toFixed(6))) : "",
    vatMode: row.vat_mode,
    vatRate: String((row.vat_rate_basis_points ?? 2000) / 100),
    vatAmount: row.planned_vat_amount == null ? "" : String(row.planned_vat_amount),
  };
}

/** The parts of a price besides its amount. VAT is left out when the workspace has it off. */
function priceTerms(price: PriceDraft, vatOn: boolean) {
  const vatMode = vatOn && !price.currency ? price.vatMode : "none";
  return {
    currency: price.currency,
    rate: price.currency ? Number((1 / Number(price.rate)).toFixed(8)) : null,
    vatMode,
    vatRateBasisPoints: isRated(vatMode) ? Math.round(Number(price.vatRate) * 100) : null,
  };
}

function checkPrice(price: PriceDraft, errors: DraftErrors, field: string, { decimals, zero }: { decimals: number; zero: boolean }) {
  const amount = Number(price.amount);
  if (!(zero ? amount >= 0 : amount > 0)) errors[field] = "Enter an amount.";
  else if (!fitsDecimals(price.amount, decimals)) {
    errors[field] = decimals === 0 ? "Enter a whole number." : `Use at most ${decimals} decimal places.`;
  }
  if (price.currency && has(price.amount) && !(Number(price.rate) > 0)) errors[`${field}Rate`] = "Enter a rate.";
}

/** How much VAT a payment probably has, going by the price it pays. */
export function plannedPaymentVat(
  project: Pick<ApiProject, "products">,
  profit: ProjectProfit,
  /** Null when the client is paying. */
  costId: string | null,
): VatDraft {
  const standard = (basisPoints: number | null): VatDraft =>
    basisPoints ? { choice: "standard", own: "", basisPoints } : { choice: "none", own: "" };
  if (costId === null) {
    const rates = new Set(project.products.map((product) => product.vat_rate_basis_points));
    // Nothing says which part of the sale a payment covers when the rates differ.
    return rates.size === 1 ? standard([...rates][0]) : UNCHECKED_VAT;
  }
  const row = profit.groups.flatMap(({ rows }) => rows).find(({ cost }) => cost.id === costId);
  if (row?.cost.vat_mode === "amount" && row.left.vat > 0) {
    return { choice: "own", own: (row.left.vat / 100).toFixed(2) };
  }
  return standard(row?.cost.vat_rate_basis_points ?? null);
}

/** How much VAT an invoice for this total probably has, going by the agreed price. */
export function plannedInvoiceVat(
  project: Pick<ApiProject, "products">,
  profit: ProjectProfit,
  /** Null for an invoice to the client. */
  costId: string | null,
  total: string,
): VatDraft {
  const vat = plannedPaymentVat(project, profit, costId);
  if (vat.choice !== "unchecked") return vat;
  // With more than one rate, only an invoice for the whole sale has a known amount.
  const { agreed } = profit;
  return { choice: "own", own: Number(total) === agreed.gross / 100 ? (agreed.vat / 100).toFixed(2) : "" };
}

// ─── What it sells ───────────────────────────────────────────────────────────

export interface ProductDraft {
  name: string;
  quantity: string;
  price: PriceDraft;
  supplier: PriceDraft;
}

export function productBody(draft: ProductDraft, vatOn: boolean) {
  const errors: DraftErrors = {};
  if (!has(draft.name)) errors.product = "Say what you are selling.";
  if (!Number.isInteger(Number(draft.quantity)) || Number(draft.quantity) < 1) errors.quantity = "Enter a whole number.";
  // Either price can wait until it is agreed.
  if (has(draft.price.amount)) checkPrice(draft.price, errors, "price", { decimals: 4, zero: true });
  if (has(draft.supplier.amount)) checkPrice(draft.supplier, errors, "supplier", { decimals: 4, zero: true });
  if (Object.keys(errors).length > 0) return { errors };
  const { vatMode, vatRateBasisPoints } = priceTerms(draft.price, vatOn);
  const body = {
    name: draft.name.trim(),
    quantity: Number(draft.quantity),
    unitPrice: has(draft.price.amount) ? Number(draft.price.amount) : null,
    vatMode,
    vatRateBasisPoints,
    supplier: Number(draft.supplier.amount) > 0
      ? { unitPrice: Number(draft.supplier.amount), ...priceTerms(draft.supplier, vatOn) }
      : null,
  };
  return { body } satisfies Checked<typeof body>;
}

type ProductBody = NonNullable<ReturnType<typeof productBody>["body"]>;

/** The product and its supplier price as they will read once saved. */
export function draftProduct(body: ProductBody): { products: ApiProjectProduct[]; costs: ApiProjectCost[] } {
  const id = "draft-product";
  return {
    products: [{
      id, name: body.name, quantity: body.quantity, unit_price: body.unitPrice,
      vat_mode: body.vatMode, vat_rate_basis_points: body.vatRateBasisPoints,
    }],
    costs: body.supplier
      ? [draftCost({
          group: "production", name: body.name, plannedAmount: body.supplier.unitPrice, plannedVatAmount: null,
          shareBasisPoints: 0, ...body.supplier,
        }, { product_id: id })]
      : [],
  };
}

// ─── What it costs ───────────────────────────────────────────────────────────

export interface CostDraft {
  group: ProjectCostGroup;
  name: string;
  /** The whole amount, or a partner's fixed amount. */
  price: PriceDraft;
  /** A partner's percentage of the profit. */
  share: string;
}

/** What a new cost starts as. Many partners and most freight carry no VAT. */
export const emptyCost = (group: ProjectCostGroup): CostDraft => ({
  group, name: "", price: emptyPrice(group === "partners" || group === "shipping" ? "none" : "plus"), share: "",
});

export interface CostBody {
  group: ProjectCostGroup;
  name: string;
  plannedAmount: number;
  currency: string | null;
  rate: number | null;
  vatMode: ProjectVatMode;
  vatRateBasisPoints: number | null;
  plannedVatAmount: number | null;
  shareBasisPoints: number;
}

export function costBody(
  draft: CostDraft,
  { vatOn, otherShares, unplanned = false }: {
    vatOn: boolean;
    /** Basis points already promised to other partners. */
    otherShares: number;
    /** Lets a cost that was only ever paid, never planned, stay without an amount. */
    unplanned?: boolean;
  },
): Checked<CostBody> {
  const errors: DraftErrors = {};
  const partner = draft.group === "partners";
  const price = partner ? { ...draft.price, currency: null } : draft.price;
  const share = Number(draft.share);
  if (!has(draft.name)) errors.name = "Enter a name.";
  if (partner) {
    if (has(price.amount)) checkPrice(price, errors, "amount", { decimals: 2, zero: true });
    if (!(share >= 0) || !fitsDecimals(draft.share || "0", 2)) {
      errors.share = "Enter a percentage.";
    } else if (otherShares / 100 + share > 100) {
      errors.share = `Shares would add up to ${otherShares / 100 + share}%. The most is 100%.`;
    } else if (!unplanned && !errors.amount && !(Number(price.amount) > 0) && !(share > 0)) {
      errors.amount = "Enter a fixed amount, a share, or both.";
    }
  } else if (has(price.amount) || !unplanned) {
    checkPrice(price, errors, "amount", {
      decimals: price.currency ? originalCurrencyDecimals(price.currency) : 2, zero: unplanned,
    });
  }
  const terms = Object.keys(errors).length > 0 ? null : priceTerms(price, vatOn);
  const partVat = terms?.vatMode === "amount";
  if (partVat && !(has(price.vatAmount) && Number(price.vatAmount) >= 0 && fitsDecimals(price.vatAmount, 2)
    && Number(price.vatAmount) <= Number(price.amount))) {
    errors.vatAmount = "Enter VAT that is no more than the amount.";
  }
  if (!terms || errors.vatAmount) return { errors };
  return {
    body: {
      group: draft.group,
      name: draft.name.trim(),
      plannedAmount: Number(price.amount),
      ...terms,
      plannedVatAmount: partVat ? Number(price.vatAmount) : null,
      shareBasisPoints: partner ? Math.round(share * 100) : 0,
    },
  };
}

/** A cost as it will read once saved. */
export function draftCost(body: CostBody, rest: Partial<ApiProjectCost> = {}): ApiProjectCost {
  return {
    id: "draft",
    group: body.group,
    name: body.name,
    planned_amount: body.plannedAmount,
    product_id: null,
    planned_currency: body.currency,
    planned_rate: body.rate,
    vat_mode: body.vatMode,
    vat_rate_basis_points: body.vatRateBasisPoints,
    planned_vat_amount: body.plannedVatAmount,
    share_basis_points: body.shareBasisPoints,
    is_final: false,
    ...rest,
  };
}

export const savedCost = (cost: ApiProjectCost): CostDraft => ({
  group: cost.group,
  name: cost.name,
  price: savedPrice(cost, cost.planned_amount || null),
  share: cost.share_basis_points ? String(cost.share_basis_points / 100) : "",
});
