import { invoiceList } from "@/lib/invoices";
import { formatCurrency } from "@/lib/utils";
import type { ApiPaymentPart } from "@/types";

/** What each part of a payment is for, once an invoice says so for any of it. */
export function PaymentParts({ parts, currency }: { parts: readonly ApiPaymentPart[]; currency: string }) {
  if (!parts.some((part) => part.own_amount < part.amount)) return null;
  const loose = parts.some((part) => part.own_amount > 0);
  return (
    <section aria-label="What it is for" className="space-y-2.5 rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px]">
      <h3 className="font-medium">What it is for</h3>
      <ul className="space-y-2">
        {parts.map((part) => (
          <li key={`${part.project_id} ${part.cost_name} ${part.client_id}`} className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 break-words">
              {part.project_name ?? part.client_name ?? "No project or client yet"}
              <span className="block text-xs text-muted-foreground">
                {[part.cost_name, part.invoices.length > 0 ? invoiceList(part.invoices) : "on no invoice"].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="flex-none font-semibold tabular-nums">{formatCurrency(part.amount, currency)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {loose
          ? "What is on an invoice follows the invoice. The choice below is for the rest."
          : "All of it follows its invoices, so the choice below changes nothing while it is on them."}
      </p>
    </section>
  );
}
