"use client";

import { useVatStartDate } from "@/hooks/use-vat";

/** Why spending can look lower than the budget someone set. Nothing shows while VAT is off. */
export function BudgetVatNote() {
  if (!useVatStartDate()) return null;
  return (
    <p className="rounded-xl border border-border/60 bg-secondary/40 px-4 py-3 text-sm">
      Spending and income here leave VAT out. Your budgets keep the amounts you set, so if you allowed for VAT in one,
      spending against it will look lower. Change the amount if you want to.
    </p>
  );
}
