"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWorkspaceCurrency } from "@/hooks/use-api";
import { formatCalendarDate } from "@/lib/civil-date";
import { formatExchangeRate, formatOriginalAmount } from "@/lib/foreign-payment";
import { formatCurrency } from "@/lib/utils";
import type { ApiTransaction } from "@/types";

/** Read-only, so reconciled payments and viewers can still see the rate and fee. */
export function ForeignPaymentDetails({
  transaction,
  onClose,
}: {
  transaction: ApiTransaction | null;
  onClose: () => void;
}) {
  const homeCurrency = useWorkspaceCurrency();
  const { original_currency: currency, original_amount: amount } = transaction ?? {};
  if (!transaction || !currency || amount == null) return null;

  const incoming = transaction.type === "income";
  const rows = [
    [
      incoming ? "Total that arrived in your account" : "Total that left your account",
      formatCurrency(transaction.amount, homeCurrency),
    ],
    [incoming ? "Amount received" : "Amount sent", formatOriginalAmount(amount, currency)],
    ...(transaction.exchange_rate
      ? [["Rate", formatExchangeRate(transaction.exchange_rate, currency, homeCurrency)]]
      : []),
    ["Fee", transaction.fee_amount
      ? `${formatCurrency(transaction.fee_amount, homeCurrency)}, included in the total`
      : "None entered. The rate includes any bank charges"],
  ];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{transaction.payee || transaction.category}</DialogTitle>
          <DialogDescription>
            {formatCalendarDate(transaction.date)}
            {transaction.status === "pending" && " · Pending, so the total may still change"}
          </DialogDescription>
        </DialogHeader>
        <dl className="divide-y divide-border/60 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
