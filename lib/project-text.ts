import { formatOriginalAmount } from "@/lib/foreign-payment";
import type { ProjectCostRow, ProjectPartnerRow } from "@/lib/project-profit";
import { formatCurrency } from "@/lib/utils";
import type { ProjectStatus } from "@/types";

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  active: "Active", finished: "Finished", cancelled: "Cancelled",
};

/** Turns pence into words for the project screens, which all count in pence. */
export interface ProjectMoney {
  currency: string;
  /** £1,200.00, or −£1,200.00 below zero. */
  plain: (minor: number) => string;
  /** The same with a plus sign above zero. */
  signed: (minor: number) => string;
}

export function projectMoney(currency: string): ProjectMoney {
  const plain = (minor: number) => (minor < 0 ? "−" : "") + formatCurrency(Math.abs(minor) / 100, currency);
  return { currency, plain, signed: (minor) => (minor > 0 ? "+" : "") + plain(minor) };
}

export function percent(value: number): string {
  return `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
}

const CURRENCY_WORDS: Record<string, string> = { GBP: "Pounds", USD: "Dollars", EUR: "Euros" };

/** The everyday word for a currency, or its code. */
export const currencyWord = (currency: string) => CURRENCY_WORDS[currency] ?? currency;

/** What one unit of the home currency buys, the way round suppliers quote it: $1.25. */
export function rateText(homePerUnit: number, currency: string): string {
  const [whole, decimals] = String(Number((1 / homePerUnit).toFixed(4))).split(".");
  const symbol = formatOriginalAmount(0, currency).replace(/[\d.,]+/, "");
  return `${symbol}${whole}.${(decimals ?? "").padEnd(2, "0")}`;
}

const original = (tenThousandths: number, currency: string) => formatOriginalAmount(tenThousandths / 10_000, currency);

export function costName({ cost, product }: Pick<ProjectCostRow, "cost" | "product">): string {
  return product
    ? `${cost.name}, ${product.quantity.toLocaleString("en-GB")} ${product.quantity === 1 ? "unit" : "units"}`
    : cost.name;
}

export function partnerTerms({ cost, fixed }: Pick<ProjectPartnerRow, "cost" | "fixed">, money: ProjectMoney): string {
  const terms = [
    fixed ? `${money.plain(fixed)} fixed` : "",
    cost.share_basis_points ? `${cost.share_basis_points / 100}% of the profit` : "",
  ].filter(Boolean).join(" plus ") || "No terms yet";
  return cost.vat_mode === "none" ? terms : `${terms}, plus VAT`;
}

/** The small print under a cost in the plan. */
export function costNote(row: ProjectCostRow, money: ProjectMoney): string {
  const { cost, plan, paid, fees } = row;
  const notes: string[] = [];
  if (row.original) {
    const { currency, planned, paid: sent } = row.original;
    notes.push(`${original(sent, currency)} paid of ${original(planned, currency)}`);
    notes.push(`planned at ${rateText(cost.planned_rate!, currency)}`);
    const converted = paid.net - fees;
    if (sent > 0 && converted > 0) notes.push(`paid at ${rateText(converted / 100 / (sent / 10_000), currency)}`);
  }
  if (fees) notes.push(`includes ${money.plain(fees)} in transfer fees`);
  if (!plan.gross && paid.gross) notes.push("not in the plan");
  if (plan.vat && cost.vat_mode === "amount") {
    notes.push(`${money.plain(plan.gross)} to pay, ${money.plain(plan.vat)} of it VAT you reclaim`);
  } else if (plan.vat) {
    notes.push(`${money.plain(plan.gross)} with VAT`);
  } else if (paid.vat) {
    notes.push(`plus ${money.plain(paid.vat)} VAT paid, which you reclaim`);
  }
  if (cost.is_final && plan.gross > paid.gross) notes.push("nothing more to pay");
  return notes.join(" · ");
}

/** How far a figure is from the plan, or null when it is on it. */
export function againstPlan(difference: number, kind: "cost" | "income", money: ProjectMoney): string | null {
  if (difference === 0) return null;
  const words = kind === "cost" ? ["over", "under"] : ["more", "less"];
  return `${money.plain(Math.abs(difference))} ${words[difference > 0 ? 0 : 1]}`;
}
