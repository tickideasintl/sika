import { toMinorUnits } from "@sika/core/money";
import { splitPayment, splitVat, type VatSplit } from "@sika/core/vat";
import type {
  ApiProject,
  ApiProjectCost,
  ApiProjectPayment,
  ApiProjectProduct,
  ProjectCostGroup,
} from "@/types";

/**
 * Every figure on a project, from its plan and its payments.
 *
 * Works in pence and rounds half up, once per price or payment. "net" is yours or
 * costs you, "vat" is HMRC's, and "gross" is what moves through the bank. What is
 * unpaid is worked out by taking gross from gross and VAT from VAT, so a deposit
 * nobody has checked for VAT still gives the right expected profit.
 *
 * Another currency is kept in ten-thousandths of its unit, the precision it is
 * stored in, and is only converted at the end. Taking pounds from pounds instead
 * would hide a bad rate on the deposit until the last payment.
 */

/** Carries a sentence written for the user. */
export class ProjectError extends Error {}

export const PROJECT_COST_GROUPS: { id: ProjectCostGroup; label: string }[] = [
  { id: "samples", label: "Samples" },
  { id: "production", label: "Production" },
  { id: "shipping", label: "Shipping & duty" },
  { id: "partners", label: "Partners" },
  { id: "other", label: "Other" },
];

/** The id of the row that holds spending with no cost, which only a deleted cost leaves behind. */
export const UNSORTED_COST_ID = "unsorted";

const ZERO: VatSplit = { net: 0, vat: 0, gross: 0 };
const FOUR_PLACES = 10_000;
const RATE_PLACES = 100_000_000;
const two = BigInt(2);

const fourPlaces = (amount: number) => Math.round(amount * FOUR_PLACES);
const ratePlaces = (rate: number) => Math.round(rate * RATE_PLACES);

/** left × right ÷ divisor, rounded half up. */
function multiplied(left: number, right: number, divisor: number): number {
  const by = BigInt(divisor);
  return Number((BigInt(left) * BigInt(right) * two + by) / (by * two));
}

function dividedUp(value: number, divisor: number): number {
  return Math.ceil(value / divisor);
}

const add = (left: VatSplit, right: VatSplit): VatSplit => ({
  net: left.net + right.net,
  vat: left.vat + right.vat,
  gross: left.gross + right.gross,
});
const sum = <Row>(rows: readonly Row[], value: (row: Row) => VatSplit) =>
  rows.reduce((total, row) => add(total, value(row)), ZERO);
const sumOf = <Row>(rows: readonly Row[], value: (row: Row) => number) =>
  rows.reduce((total, row) => total + value(row), 0);
const share = (pool: number, basisPoints: number) => multiplied(Math.max(0, pool), basisPoints, 10_000);

/** A typed price split into what is yours, the VAT, and what moves through the bank. */
export function splitPrice(
  typed: number,
  price: Pick<ApiProjectCost, "vat_mode" | "vat_rate_basis_points"> & { planned_vat_amount?: number | null },
): VatSplit {
  if (price.vat_mode === "amount") {
    const vat = Math.min(typed, toMinorUnits(price.planned_vat_amount ?? 0));
    return { net: typed - vat, vat, gross: typed };
  }
  return splitVat(typed, price.vat_mode, price.vat_rate_basis_points ?? 0);
}

/** A unit price in whole pence, for showing. Totals multiply the price as typed. */
export const unitPence = (unitPrice: number) => multiplied(fourPlaces(unitPrice), 100, FOUR_PLACES);

const paymentSplit = (payment: Pick<ApiProjectPayment, "amount" | "vat_amount">) =>
  splitPayment(payment.amount, payment.vat_amount);

/** The bill less what was paid, and its VAT less the VAT already on payments. */
function unpaid(planned: VatSplit, paid: VatSplit): VatSplit {
  const gross = Math.max(0, planned.gross - paid.gross);
  const vat = Math.min(gross, Math.max(0, planned.vat - paid.vat));
  return { net: gross - vat, vat, gross };
}

interface CostFigures {
  /** For a partner this includes the share of the planned profit. */
  plan: VatSplit;
  paid: VatSplit;
  /** Transfer fees inside what was paid. */
  fees: number;
  left: VatSplit;
  /** Before VAT. */
  expected: number;
}

export interface ProjectCostRow extends CostFigures {
  cost: ApiProjectCost;
  product: ApiProjectProduct | null;
  /** The price in its own currency, in ten-thousandths, when it is not the home one. */
  original: { currency: string; planned: number; paid: number } | null;
}

export interface ProjectPartnerRow extends ProjectCostRow {
  /** Before VAT, like everything a partner is compared on. */
  fixed: number;
  share: number;
  agreed: number;
  leftFixed: number;
  leftShare: number;
  /** Paid beyond what is agreed. It stays a cost unless it is returned. */
  ahead: number;
}

export interface ProjectGroup extends CostFigures {
  id: ProjectCostGroup;
  label: string;
  rows: ProjectCostRow[];
}

export interface ProjectUnit {
  quantity: number;
  price: VatSplit;
  supplier: number;
  other: number;
  shares: number;
  profit: number;
  /** Null when the supplier price is no lower than the sale price. */
  breakEven: number | null;
  /** The lowest price that covers the costs, with the VAT price beside it. */
  floor: VatSplit;
}

export interface ProjectProfit {
  /** False until everything being sold has a price. Profit means nothing before that. */
  priced: boolean;
  agreed: VatSplit;
  received: VatSplit;
  /** What the client still has to pay. */
  due: VatSplit;
  expectedSale: number;
  groups: ProjectGroup[];
  partners: ProjectPartnerRow[];
  cost: CostFigures;
  profitBeforeShares: number;
  shares: number;
  /** The part of what is still to pay that is an estimated or due share. */
  sharesLeft: number;
  /** Shares are owed only once the project is finished and the client has paid in full. */
  sharesDue: boolean;
  plannedProfit: number;
  receivedLessSpent: number;
  inTheBank: number;
  vatSoFar: number;
  vatToCome: number;
  /** VAT the client pays less VAT reclaimed. Below zero when HMRC pays. */
  vatForHmrc: number;
  expectedProfit: number;
  /** A percentage, or null with no sale to divide by. */
  margin: number | null;
  unit: ProjectUnit | null;
}

type ProfitInput = Pick<ApiProject, "status" | "products" | "costs"> & {
  payments: (Pick<
    ApiProjectPayment,
    "type" | "cost_id" | "amount" | "vat_amount" | "fee_amount" | "original_currency" | "original_amount"
  > & Partial<Pick<ApiProjectPayment, "is_refund">>)[];
};

export function projectProfit({ status, products, costs, payments }: ProfitInput): ProjectProfit {
  // Nothing more is expected either way once a project is cancelled.
  const cancelled = status === "cancelled";
  const priced = products.length > 0 && products.every((product) => product.unit_price != null);
  const agreed = sum(products, (product) =>
    splitPrice(multiplied(product.quantity, fourPlaces(product.unit_price ?? 0), FOUR_PLACES / 100), product));

  const known = new Set(costs.map(({ id }) => id));
  const costOf = (payment: ProfitInput["payments"][number]) =>
    payment.cost_id && known.has(payment.cost_id)
      ? payment.cost_id
      // Money back from a supplier is never the client paying, even once its cost is deleted.
      : payment.type === "expense" || payment.is_refund ? UNSORTED_COST_ID : null;
  const byCost = Map.groupBy(payments.filter(({ type }) => type !== "giving"), costOf);
  const received = sum(byCost.get(null) ?? [], paymentSplit);
  const due = cancelled ? ZERO : unpaid(agreed, received);
  const expectedSale = received.net + due.net;

  const allCosts = byCost.has(UNSORTED_COST_ID)
    ? [...costs, {
        id: UNSORTED_COST_ID, group: "other", name: "Not matched to a cost", planned_amount: 0, product_id: null,
        planned_currency: null, planned_rate: null, vat_mode: "none", vat_rate_basis_points: null,
        planned_vat_amount: null, share_basis_points: 0, is_final: false,
      } satisfies ApiProjectCost]
    : costs;

  const rows = allCosts.map((cost): ProjectCostRow => {
    const own = (byCost.get(cost.id) ?? []).map((payment) => ({ payment, sign: payment.type === "income" ? -1 : 1 }));
    const paid = sum(own, ({ payment, sign }) => {
      const { net, vat, gross } = paymentSplit(payment);
      return { net: sign * net, vat: sign * vat, gross: sign * gross };
    });
    const fees = sumOf(own, ({ payment, sign }) => sign * toMinorUnits(payment.fee_amount ?? 0));
    const product = products.find(({ id }) => id === cost.product_id) ?? null;
    const quantity = product?.quantity ?? 1;
    const typed = fourPlaces(cost.planned_amount);

    if (cost.planned_currency && cost.planned_rate) {
      const rate = ratePlaces(cost.planned_rate);
      const toHome = (original: number) => multiplied(original, rate, (FOUR_PLACES * RATE_PLACES) / 100);
      const planned = typed * quantity;
      const paidOriginal = sumOf(own, ({ payment, sign }) => {
        if (payment.original_currency === cost.planned_currency && payment.original_amount != null) {
          return sign * fourPlaces(payment.original_amount);
        }
        // Entered in the home currency only. A fee or import VAT never reached the supplier.
        const { gross, vat } = paymentSplit(payment);
        const sent = Math.max(0, gross - vat - toMinorUnits(payment.fee_amount ?? 0));
        return sign * multiplied(sent, (FOUR_PLACES * RATE_PLACES) / 100, rate);
      });
      const plan = toHome(planned);
      const left = cancelled || cost.is_final ? 0 : toHome(Math.max(0, planned - paidOriginal));
      return {
        cost, product, paid, fees,
        original: { currency: cost.planned_currency, planned, paid: paidOriginal },
        plan: { net: plan, vat: 0, gross: plan },
        left: { net: left, vat: 0, gross: left },
        expected: paid.net + left,
      };
    }

    const plan = splitPrice(multiplied(typed, quantity, FOUR_PLACES / 100), cost);
    const left = cancelled || cost.is_final ? ZERO : unpaid(plan, paid);
    return { cost, product, paid, fees, original: null, plan, left, expected: paid.net + left.net };
  });

  const plain = rows.filter(({ cost }) => cost.group !== "partners");
  const partnerRows = rows.filter(({ cost }) => cost.group === "partners");
  const fixed = sumOf(partnerRows, ({ plan }) => plan.net);
  const plannedBeforeShares = agreed.net - sumOf(plain, ({ plan }) => plan.net) - fixed;
  const profitBeforeShares = expectedSale - sumOf(plain, ({ expected }) => expected)
    - (cancelled ? sumOf(partnerRows, ({ paid }) => paid.net) : fixed);

  const partners = partnerRows.map((row): ProjectPartnerRow => {
    const { cost, paid } = row;
    // A share is worked out before VAT, with VAT on top if they charge it.
    const withVat = (net: number) =>
      splitVat(net, cost.vat_mode === "none" ? "none" : "plus", cost.vat_rate_basis_points ?? 0);
    const plan = add(row.plan, withVat(share(plannedBeforeShares, cost.share_basis_points)));
    if (cancelled) {
      return {
        ...row, plan, left: ZERO, expected: paid.net,
        fixed: row.plan.net, share: 0, agreed: paid.net, leftFixed: 0, leftShare: 0, ahead: 0,
      };
    }
    const profitShare = share(profitBeforeShares, cost.share_basis_points);
    const bill = add(row.plan, withVat(profitShare));
    const left = unpaid(bill, paid);
    // Payments count against the fixed amount first.
    const leftFixed = Math.min(left.net, Math.max(0, row.plan.net - paid.net));
    return {
      ...row, plan, left, expected: paid.net + left.net,
      fixed: row.plan.net, share: profitShare, agreed: bill.net,
      leftFixed, leftShare: left.net - leftFixed, ahead: Math.max(0, paid.net - bill.net),
    };
  });

  const figures = (list: ProjectCostRow[]): CostFigures => ({
    plan: sum(list, (row) => row.plan),
    paid: sum(list, (row) => row.paid),
    left: sum(list, (row) => row.left),
    fees: sumOf(list, (row) => row.fees),
    expected: sumOf(list, (row) => row.expected),
  });
  const everyRow = [...plain, ...partners];
  const groups = PROJECT_COST_GROUPS.map((group) => {
    const own = everyRow.filter(({ cost }) => cost.group === group.id);
    return { ...group, rows: own, ...figures(own) };
  });
  const cost = figures(everyRow);
  const shares = sumOf(partners, (row) => row.share);
  const expectedProfit = expectedSale - cost.expected;
  const vatSoFar = received.vat - cost.paid.vat;
  const vatToCome = due.vat - cost.left.vat;

  return {
    priced, agreed, received, due, expectedSale, groups, partners, cost, profitBeforeShares, shares,
    sharesLeft: sumOf(partners, (row) => row.leftShare),
    sharesDue: status === "finished" && priced && due.gross === 0,
    plannedProfit: agreed.net - cost.plan.net,
    receivedLessSpent: received.net - cost.paid.net,
    inTheBank: received.gross - cost.paid.gross,
    vatSoFar, vatToCome,
    vatForHmrc: vatSoFar + vatToCome,
    expectedProfit,
    margin: expectedSale > 0 ? (expectedProfit / expectedSale) * 100 : null,
    unit: priced && !cancelled ? eachUnit(products, agreed.net, plain, cost.expected - shares, shares) : null,
  };
}

/** Shown for one product sold more than once, where a figure per unit means something. */
function eachUnit(
  products: ApiProjectProduct[],
  sale: number,
  plain: ProjectCostRow[],
  beforeShares: number,
  shares: number,
): ProjectUnit | null {
  const [product] = products;
  if (products.length !== 1 || product.quantity < 2) return null;
  const { quantity } = product;
  const supplierTotal = sumOf(plain.filter((row) => row.product), (row) => row.expected);
  const otherTotal = beforeShares - supplierTotal;
  // A refund can leave a cost below zero.
  const each = (total: number) => Math.sign(total) * multiplied(Math.abs(total), 1, quantity);
  const price = splitPrice(unitPence(product.unit_price ?? 0), product);
  const [supplier, other, shared] = [each(supplierTotal), each(otherTotal), each(shares)];
  const spread = sale - supplierTotal;
  return {
    quantity, price, supplier, other, shares: shared,
    profit: price.net - supplier - other - shared,
    breakEven: spread > 0 ? Math.max(1, dividedUp(otherTotal * quantity, spread)) : null,
    floor: splitVat(
      Math.max(0, dividedUp(beforeShares, quantity)),
      product.vat_mode === "none" ? "none" : "plus",
      product.vat_rate_basis_points ?? 0,
    ),
  };
}
