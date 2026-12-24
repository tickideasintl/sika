"use client";

import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { FigureStrip } from "@/components/dashboard/figure-strip";
import { VatRateSelect } from "@/components/dashboard/vat/vat-rate-select";
import { useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { type Bill, billFor, draftRebillVat, type RebillVatDraft } from "@/lib/rebill";
import { formatCurrency } from "@/lib/utils";

const RULES = "https://www.gov.uk/guidance/vat-costs-or-disbursements-passed-to-customers";
const pounds = (amount: number) => formatCurrency(amount, "GBP");

/** How VAT works on the client's bill for one cost, and what that comes to when it is known. */
export function RebillVatFields({
  terms,
  draft,
  onChange,
  bill,
  kept,
  vatPaid,
  isUnchecked = false,
}: {
  terms: "at_cost" | "fixed";
  draft: RebillVatDraft;
  onChange: (draft: RebillVatDraft) => void;
  /** Null until the amount is known. At cost, an outgoing's bill waits for each payment. */
  bill: Bill | null;
  /** What to call the bill without its VAT, and how much that is. */
  kept?: readonly [label: string, amount: number];
  /** VAT marked as reclaimed in the payment. */
  vatPaid?: number;
  /** Whether nobody has checked the VAT in the payment. */
  isUnchecked?: boolean;
}) {
  const labels = usePartyLabels();
  const atCost = terms === "at_cost";
  const { mode } = draft;
  const options: { value: RebillVatDraft["mode"]; label: string }[] = [
    { value: "plus", label: "Plus VAT" },
    ...(atCost ? [] : [{ value: "included" as const, label: "Including VAT" }]),
    { value: "none", label: "No VAT" },
    ...(mode === "unset" ? [{ value: "unset" as const, label: "Not chosen yet" }] : []),
  ];
  return (
    <div className="space-y-2.5">
      <ChoiceChips
        label={`VAT when you bill the ${labels.lowerSingular}`}
        options={options}
        value={mode}
        onChange={(next) => onChange({ ...draft, mode: next })}
      />
      {(mode === "plus" || mode === "included") && (
        <VatRateSelect value={draft.rate} onChange={(rate) => onChange({ ...draft, rate })} />
      )}
      <div aria-live="polite" className="space-y-2.5 empty:hidden">
        {bill && (
          <FigureStrip
            figures={[
              ["They owe", pounds(bill.total)],
              ...(kept && bill.vat !== null
                ? [[kept[0], pounds(kept[1])], ["VAT for HMRC", pounds(bill.vat)]] as const
                : []),
            ]}
          />
        )}
        {mode === "none" && atCost && !!vatPaid && (
          <p className="text-sm text-destructive">
            You have marked {pounds(vatPaid)} of VAT in this payment to reclaim. HMRC does not allow that when you pass
            the cost on with no VAT, so choose No VAT for the payment too.
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {mode === "unset"
          ? `Nobody has said, so they are billed ${atCost ? "exactly what you paid" : "the price as it is"}.`
          : mode === "none"
            ? atCost
              ? "Only for something that was theirs to pay for, which you paid with their permission and pass on at exactly what it cost."
              : "Only if what you are selling them carries no VAT."
            : mode === "included"
              ? "The price already has VAT inside it."
              : atCost
                ? `For your own costs, such as travel. They owe the cost without any VAT you reclaim, plus VAT.${
                    isUnchecked ? " Nobody has checked the VAT in this payment, so it counts as having none." : ""
                  }`
                : "VAT goes on top of the price."}{" "}
        <a href={RULES} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
          HMRC&apos;s rules
        </a>
      </p>
    </div>
  );
}

/** The same choice for one expense tagged to a client. */
export function TaggedCostVatFields({ paymentId, draft, onChange, amount, vatAmount }: {
  /** Null while it is being added. */
  paymentId: string | null;
  draft: RebillVatDraft;
  onChange: (draft: RebillVatDraft) => void;
  amount: string | number;
  /** The VAT in the payment. Null when nobody has checked. */
  vatAmount: number | null;
}) {
  const labels = usePartyLabels();
  const { data } = useApiQuery<{ outgoing: { name: string } | null }>(
    paymentId ? `/api/transactions/${paymentId}/outgoing` : null,
  );
  if (paymentId && !data) return null;
  if (data?.outgoing) {
    return (
      <p className="rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px]">
        This pays for {data.outgoing.name}, which decides what the {labels.lowerSingular} is billed. To change the VAT
        on their bill, edit it in Outgoings.
      </p>
    );
  }
  const paid = Number(amount);
  const known = paid > 0 && paid < 100_000_000 && (vatAmount ?? 0) <= paid;
  return (
    <RebillVatFields
      terms="at_cost"
      draft={draft}
      onChange={onChange}
      bill={known
        ? billFor({
            amountPaid: paid, rebillMode: "at_cost", rebillAmount: null, vatPaid: vatAmount,
            vat: draftRebillVat("at_cost", draft),
          })
        : null}
      kept={["Costs you", paid - (vatAmount ?? 0)]}
      vatPaid={vatAmount ?? 0}
      isUnchecked={vatAmount === null}
    />
  );
}
