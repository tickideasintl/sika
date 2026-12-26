import { useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import type { RefundCandidate, RefundSuggestion } from "@/lib/refund-suggestions";

/** What a payment may be a refund of. Pass null to ask nothing. */
export function useRefundSuggestion(payment: (RefundCandidate & { id?: string }) | null) {
  const ready = payment && payment.type !== "giving" && payment.amount > 0 && payment.date
    && (payment.id || payment.payee || payment.notes);
  const query = ready
    ? new URLSearchParams({
        type: payment.type, amount: String(payment.amount), date: payment.date,
        ...(payment.id && { id: payment.id }),
        ...(payment.payee && { payee: payment.payee }),
        ...(payment.notes && { notes: payment.notes }),
      }).toString()
    : null;
  const settled = useDebounce(query, 300);
  const { data } = useApiQuery<{ suggestion: RefundSuggestion | null; set_aside: number }>(
    settled && settled === query ? `/api/transactions/refund-suggestion?${settled}` : null,
  );
  // An answer about an earlier version of the payment says nothing about this one.
  return settled === query ? data : undefined;
}
