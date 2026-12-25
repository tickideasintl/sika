"use client";

import { Button } from "@/components/ui/button";
import { FieldError, send, useSave } from "@/components/dashboard/projects/form-dialog";
import { useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { ApiPartCheck } from "@/types";

const pounds = (amount: number) => formatCurrency(amount, "GBP");
const keyOf = (check: ApiPartCheck) => `${check.invoice_id} ${check.transaction_id}`;

/**
 * Payments matched before Sika counted each part by its invoice, where the two disagree.
 * No figure moves until someone says what the part was for.
 */
export function PartChecks({ projectId, clientId, canEdit, onSaved }: {
  /** Only those that change this project. */
  projectId?: string;
  /** Only those that change what this client owes. */
  clientId?: string;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const labels = usePartyLabels();
  const { data, refresh } = useApiQuery<{ checks: ApiPartCheck[] }>("/api/invoices/checks");
  const { saving, failure, save } = useSave();
  const checks = (data?.checks ?? []).filter(({ counts_on: now, belongs_on: next }) => [now, next].some((place) =>
    (projectId === undefined || place.project_id === projectId) && (clientId === undefined || place.client_id === clientId)));
  if (checks.length === 0) return null;

  const nameOf = (place: ApiPartCheck["counts_on"]) => place.project_name ?? place.client_name;
  const answer = async (check: ApiPartCheck, move: boolean) => {
    const saved = await save(
      () => send("/api/invoices/checks", "POST", { invoiceId: check.invoice_id, transactionId: check.transaction_id, move }),
      move
        ? { title: `Counted for ${nameOf(check.belongs_on)}`, description: "It is still one payment in Transactions." }
        : { title: "Left as it is", description: "No figure has changed." },
    );
    if (!saved) return;
    refresh();
    onSaved();
  };
  return (
    <section aria-label="Check what payments were for" className="space-y-3 rounded-xl border border-border/60 bg-secondary/40 px-4 py-3.5 text-sm">
      <div className="space-y-1">
        <h2 className="font-medium">Check what {checks.length === 1 ? "this payment was" : "these payments were"} for</h2>
        <p className="text-[13px] text-muted-foreground">
          Sika can now count part of a payment on a project and part for a {labels.lowerSingular}.
          {checks.length === 1 ? " This one was" : " These were"} matched before that, so nothing has changed yet.
          If you already allowed for it another way, such as in the price, leave it as it is.
        </p>
      </div>
      <ul className="space-y-3">
        {checks.map((check) => {
          const now = nameOf(check.counts_on);
          const next = nameOf(check.belongs_on);
          return (
            <li key={keyOf(check)} className="space-y-2.5 border-t border-border/60 pt-3">
              <p className="break-words tabular-nums">
                {check.payee ?? "A payment"}, {pounds(check.payment_amount)} on {formatDate(check.date)}.{" "}
                {pounds(check.amount)} of it is on invoice {check.invoice_number} for {next}, but{" "}
                {now ? `counts for ${now}` : `does not count for any project or ${labels.lowerSingular}`}.
              </p>
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={saving} onClick={() => void answer(check, true)}>
                    Count {pounds(check.amount)} for {next}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void answer(check, false)}>
                    Leave it as it is
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <FieldError>{failure ?? undefined}</FieldError>
    </section>
  );
}
