"use client";

import type { ReactNode } from "react";
import { ArrowDownRight, ArrowLeftRight, MoreHorizontal, TrendingUp } from "lucide-react";
import { exchangeRate } from "@sika/core/foreign-payment";
import { EmptyState } from "@/components/dashboard/panel";
import { useProjectMoney, useVatOn } from "@/components/dashboard/projects/price-fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatOriginalAmount } from "@/lib/foreign-payment";
import { invoiceList, invoicesOn } from "@/lib/invoices";
import { moneyTypeTone } from "@/lib/money-type";
import type { ProjectProfit, ProjectUnit } from "@/lib/project-profit";
import { costName, partnerTerms, rateText } from "@/lib/project-text";
import { cn, formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiProjectPayment } from "@/types";

function CardHead({ title, aside }: { title: string; aside: string }) {
  return (
    <CardHeader className="flex-row items-baseline justify-between gap-4 space-y-0 pb-4">
      <CardTitle as="h2">{title}</CardTitle>
      <span className="text-right text-[12.5px] text-muted-foreground tabular-nums">{aside}</span>
    </CardHeader>
  );
}

function Pair({ label, note, value, total = false }: { label: string; note?: string; value: string; total?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-4 border-t border-border/60 py-2.5 first:border-t-0 first:pt-0",
        total && "border-border font-semibold",
      )}
    >
      <dt>
        {label}
        {note && <span className="mt-0.5 block text-xs text-muted-foreground">{note}</span>}
      </dt>
      <dd className="flex-none tabular-nums">{value}</dd>
    </div>
  );
}

const Well = ({ children }: { children: ReactNode }) => (
  <div className="rounded-xl border border-border/60 bg-sunken p-3.5 text-[13px]">{children}</div>
);

export function UnitCard({ unit }: { unit: ProjectUnit }) {
  const money = useProjectMoney();
  const withVat = unit.price.vat > 0;
  const { quantity, breakEven } = unit;
  return (
    <Card>
      <CardHead title="Each unit" aside={`${quantity.toLocaleString("en-GB")} units`} />
      <CardContent className="space-y-3.5">
        <dl className="text-sm">
          <Pair
            label="You charge"
            note={withVat ? `The client pays ${money.plain(unit.price.gross)} with VAT` : undefined}
            value={money.plain(unit.price.net)}
          />
          <Pair label="Supplier price" value={money.plain(-unit.supplier)} />
          <Pair label="All other costs" value={money.plain(-unit.other)} />
          {unit.shares > 0 && <Pair label="Partners' profit shares" value={money.plain(-unit.shares)} />}
          <Pair total label={unit.profit < 0 ? "You lose" : "You keep"} value={money.plain(Math.abs(unit.profit))} />
        </dl>
        <Well>
          {breakEven === null ? (
            <p>The supplier price is not below your sale price, so no quantity covers the costs.</p>
          ) : breakEven > quantity ? (
            <p>
              It would take <b className="font-semibold">{breakEven.toLocaleString("en-GB")} units</b> to cover your
              costs, and this order is {quantity.toLocaleString("en-GB")}.
            </p>
          ) : (
            <>
              <p>
                Your costs are covered after{" "}
                <b className="font-semibold">
                  {breakEven.toLocaleString("en-GB")} of {quantity.toLocaleString("en-GB")} units
                </b>.
              </p>
              <div aria-hidden className="mb-2 mt-3 h-2 overflow-hidden rounded-full bg-track">
                <div className="h-full rounded-full bg-foreground" style={{ width: `${(breakEven / quantity) * 100}%` }} />
              </div>
            </>
          )}
          <p className="mt-1 text-muted-foreground tabular-nums">
            The lowest price that covers your costs is {money.plain(unit.floor.net)} a unit
            {unit.floor.vat > 0 && `, or ${money.plain(unit.floor.gross)} with VAT`}.
          </p>
        </Well>
      </CardContent>
    </Card>
  );
}

export function VatCard({ profit: r, cancelled, byInvoice }: {
  profit: ProjectProfit;
  cancelled: boolean;
  /** Whether the VAT page counts by invoice date, which this card does not. */
  byInvoice: boolean;
}) {
  const money = useProjectMoney();
  if (![r.received.vat, r.due.vat, r.cost.paid.vat, r.cost.left.vat].some((vat) => vat !== 0)) return null;
  const refund = r.vatForHmrc < 0;
  const rows: [string, number, number][] = [
    ["The client pays you", r.received.vat, r.due.vat],
    ["You pay and reclaim", r.cost.paid.vat, r.cost.left.vat],
    refund ? ["HMRC pays you", -r.vatSoFar, -r.vatToCome] : ["Left for HMRC", r.vatSoFar, r.vatToCome],
  ];
  return (
    <Card>
      <CardHead title="VAT on this project" aside="not part of your profit" />
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-y border-border bg-sunken text-[11.5px] text-muted-foreground [&>th]:py-2 [&>th]:pl-2 [&>th]:text-right [&>th]:font-medium">
            <th scope="col"><span className="sr-only">VAT</span></th>
            <th scope="col">So far</th>
            <th scope="col">To come</th>
            <th scope="col" className="pr-[var(--card-padding)]">At the end</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, soFar, toCome]) => (
            <tr key={label} className="border-b border-border/60 last:border-border last:font-semibold [&:last-child>th]:font-semibold">
              <th scope="row" className="py-3 pl-[var(--card-padding)] text-left font-normal">{label}</th>
              {[soFar, toCome, soFar + toCome].map((value, index) => (
                <td key={index} className="whitespace-nowrap py-3 pl-2 text-right tabular-nums last:pr-[var(--card-padding)]">
                  {money.plain(value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {byInvoice && (
        <p className="px-[var(--card-padding)] py-3 text-xs text-muted-foreground">
          This follows the money. The VAT page counts invoices by their date.
        </p>
      )}
      {r.priced && (
        <CardContent className="pt-4">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">From the bank to your profit</h3>
          <dl className="text-sm">
            <Pair label="In the bank from this job so far" value={money.signed(r.inTheBank)} />
            <Pair label="Client still to pay" value={money.signed(r.due.gross)} />
            <Pair label="You still have to pay" value={money.plain(-r.cost.left.gross)} />
            <Pair label={refund ? "VAT back from HMRC" : "VAT for HMRC"} value={money.signed(-r.vatForHmrc)} />
            <Pair
              total
              label={cancelled
                ? r.expectedProfit < 0 ? "Loss" : "Profit"
                : r.expectedProfit < 0 ? "Expected loss" : "Expected profit"}
              value={money.plain(Math.abs(r.expectedProfit))}
            />
          </dl>
        </CardContent>
      )}
    </Card>
  );
}

const Tag = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn("h-fit flex-none rounded-full bg-secondary px-2.5 py-1 text-xs font-medium tabular-nums", className)}>
    {children}
  </span>
);

/** A cancelled project owes partners nothing more, so only what they were paid is left to show. */
export function PartnersCard({ profit: r, cancelled }: { profit: ProjectProfit; cancelled: boolean }) {
  const money = useProjectMoney();
  if (r.partners.length === 0) return null;
  const owed = r.partners.reduce((sum, partner) => sum + partner.left.gross, 0);
  return (
    <Card>
      <CardHead title="Partners" aside={`${money.plain(owed)} still owed`} />
      <CardContent className="space-y-4">
        <ul>
          {r.partners.map((partner) => {
            const { cost, paid, left } = partner;
            const paidFigure = ["Paid", paid.net, paid.net ? "text-expense" : ""] as const;
            const figures = cancelled
              ? [paidFigure]
              : [
                  [cost.share_basis_points && !r.sharesDue ? "Agreed, estimated" : "Agreed", partner.agreed, ""] as const,
                  paidFigure,
                  ["Still owed", left.net, left.net ? "text-obligation" : ""] as const,
                ];
            return (
              <li key={cost.id} className="border-t border-border/60 py-3.5 first:border-t-0 first:pt-0">
                <div className="flex justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{cost.name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{partnerTerms(partner, money)}</p>
                  </div>
                  {partner.ahead > 0
                    ? <Tag className="bg-obligation-surface text-obligation">{money.plain(partner.ahead)} paid ahead</Tag>
                    : !cancelled && left.gross === 0 && paid.gross > 0 && <Tag>Paid</Tag>}
                </div>
                <dl className="mt-2.5 grid grid-cols-3 gap-2 tabular-nums">
                  {figures.map(([label, value, tone]) => (
                    <div key={label}>
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className={cn("text-[13.5px] font-semibold", tone)}>{money.plain(value)}</dd>
                    </div>
                  ))}
                </dl>
                {partner.leftShare > 0 && (
                  <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                    {partner.leftFixed > 0 && `${money.plain(partner.leftFixed)} of the fixed amount, and `}
                    {money.plain(partner.leftShare)} profit share,{" "}
                    {r.sharesDue
                      ? "due now"
                      : r.due.gross > 0
                        ? "due once the client has paid in full"
                        : "due once you mark the project as finished"}
                  </p>
                )}
                {paid.vat + left.vat > 0 && (
                  <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                    With VAT you {[
                      paid.gross ? `paid ${money.plain(paid.gross)}` : "",
                      left.gross ? `still owe ${money.plain(left.gross)}` : "",
                    ].filter(Boolean).join(" and ")}. You reclaim the {money.plain(paid.vat + left.vat)} VAT.
                  </p>
                )}
                {partner.ahead > 0 && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {cost.share_basis_points > 0 && partner.share === 0 && "There is no profit to share. "}
                    The extra stays a cost unless {cost.name.split(" ")[0]} returns it.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {r.priced && !cancelled && r.partners.some(({ cost }) => cost.share_basis_points > 0) && (
          <Well>
            <p className="tabular-nums">
              Profit before shares is {r.profitBeforeShares < 0 && "a loss of "}
              <b className="font-semibold">{money.plain(Math.abs(r.profitBeforeShares))}</b>.{" "}
              {r.profitBeforeShares > 0
                ? `Shares take ${money.plain(r.shares)}. Each percentage is taken from the same figure, so the order does not matter.`
                : "Profit shares are zero and partners do not carry the loss. Fixed amounts are still owed."}
            </p>
          </Well>
        )}
      </CardContent>
    </Card>
  );
}

export function PaymentsCard({
  projectId,
  payments,
  profit,
  invoices = [],
  onMove,
}: {
  projectId: string;
  payments: ApiProjectPayment[];
  profit: ProjectProfit;
  invoices?: readonly ApiInvoice[];
  /** Left out for viewers. */
  onMove?: (payment: ApiProjectPayment) => void;
}) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const rows = new Map(profit.groups.flatMap((group) => group.rows).map((row) => [row.cost.id, row]));
  const purpose = (payment: ApiProjectPayment) => {
    if (payment.notes) return payment.notes;
    const row = payment.cost_id ? rows.get(payment.cost_id) : undefined;
    if (!row) return payment.type === "income" && !payment.is_refund ? "Client payment" : "Not matched to a cost";
    if (payment.type === "income") return `Refund of ${row.cost.name}`;
    if (payment.is_refund) return "Refund to the client";
    return row.cost.group === "partners" ? "Partner payment" : costName(row);
  };
  const onInvoices = (payment: ApiProjectPayment) => {
    const rows = invoicesOn(invoices, payment.id).filter((invoice) => invoice.project_id === projectId);
    return rows.length > 0 ? ` · ${invoiceList(rows)}` : "";
  };
  return (
    <Card>
      <CardHead title="Payments" aside="also in Transactions, counted once" />
      {payments.length === 0 ? (
        <EmptyState
          icon={ArrowLeftRight}
          title="Nothing paid or received yet"
          description="Add a cost when you pay for something."
          className="border-t border-border/60"
        />
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {payments.map((payment) => {
            const incoming = payment.type === "income";
            const tone = moneyTypeTone(payment.type);
            const Icon = incoming ? TrendingUp : ArrowDownRight;
            const name = payment.payee || payment.category;
            const rate = exchangeRate({
              amount: payment.amount, feeAmount: payment.fee_amount, originalAmount: payment.original_amount,
            });
            return (
              <li key={`${payment.id} ${payment.cost_id}`} className="flex items-center gap-3 px-[var(--card-padding)] py-3">
                <span className={cn("flex size-7 flex-none items-center justify-center rounded-lg", tone.surface, tone.text)}>
                  <Icon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(payment.date)} · {purpose(payment)}{onInvoices(payment)}
                    {payment.status === "pending" && " · Pending"}
                  </p>
                </div>
                <div className="flex-none text-right text-xs text-muted-foreground tabular-nums">
                  <p className={cn("text-sm font-semibold", tone.text)}>
                    {incoming ? "+" : "−"}{money.plain(Math.round(payment.amount * 100))}
                  </p>
                  {payment.amount < payment.whole_amount && <p>of {money.plain(Math.round(payment.whole_amount * 100))}</p>}
                  {vatOn && payment.vat_amount === null && <p>VAT not checked</p>}
                  {payment.vat_amount ? (
                    <p>
                      {payment.vat_amount === payment.amount
                        ? "all VAT"
                        : `${money.plain(Math.round(payment.vat_amount * 100))} is VAT`}
                    </p>
                  ) : null}
                  {payment.original_currency && payment.original_amount !== null && (
                    <p>
                      {formatOriginalAmount(payment.original_amount, payment.original_currency)}
                      {rate && ` at ${rateText(rate, payment.original_currency)}`}
                    </p>
                  )}
                  {payment.fee_amount ? <p>with {money.plain(Math.round(payment.fee_amount * 100))} fee</p> : null}
                </div>
                {onMove && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="-mr-2 flex-none text-muted-foreground"
                    aria-label={`Move or remove ${name}, ${formatDate(payment.date)}`}
                    onClick={() => onMove(payment)}
                  >
                    <MoreHorizontal />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
