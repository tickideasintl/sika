"use client";

import { type ReactNode, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useProjectMoney, useVatOn } from "@/components/dashboard/projects/price-fields";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { type ProjectCostRow, type ProjectPartnerRow, type ProjectProfit, UNSORTED_COST_ID } from "@/lib/project-profit";
import { againstPlan, costName, costNote, partnerTerms, type ProjectMoney } from "@/lib/project-text";
import { cn } from "@/lib/utils";
import type { ApiProject, ApiProjectCost, ApiProjectProduct, ProjectCostGroup } from "@/types";

export const inlineLink =
  "rounded-[5px] text-xs font-medium text-foreground underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

const muted = (text: string) => <span className="text-muted-foreground">{text}</span>;

interface PlanActions {
  onEditCost: (cost: ApiProjectCost) => void;
  onEditProduct: (product: ApiProjectProduct) => void;
  onSetFinal: (cost: ApiProjectCost) => void;
  busy: boolean;
}

interface Line {
  id: string;
  name: ReactNode;
  note?: ReactNode;
  kind: "sale" | "group" | "cost" | "total";
  /** Plan, so far, still to come, expected at the end, against the plan. */
  cells: [ReactNode, ReactNode, ReactNode, ReactNode, ReactNode];
}

export function PlanTable({
  project,
  profit: r,
  open,
  onToggle,
  actions,
}: {
  project: ApiProject;
  profit: ProjectProfit;
  open: ReadonlySet<ProjectCostGroup>;
  onToggle: (group: ProjectCostGroup) => void;
  /** Left out for viewers. */
  actions?: PlanActions;
}) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const headingId = useId();
  const [focused, setFocused] = useState<string | null>(null);
  const difference = (value: number, kind: "cost" | "income") => againstPlan(value, kind, money) ?? muted("on plan");
  const dash = muted("–");

  const costLine = (row: ProjectCostRow): Line => ({
    id: row.cost.id,
    kind: "cost",
    name: costName(row),
    note: (
      <CostNote row={row} partner={r.partners.find(({ cost }) => cost.id === row.cost.id)} money={money} actions={actions} />
    ),
    cells: [
      money.plain(row.plan.net), money.plain(row.paid.net), money.plain(row.left.net), money.plain(row.expected),
      difference(row.expected - row.plan.net, "cost"),
    ],
  });

  const lines: Line[] = [
    {
      id: "sale",
      kind: "sale",
      name: "Sale to the client",
      note: (
        <>
          {r.agreed.vat > 0 && <span>The client pays {money.plain(r.agreed.gross)} with VAT</span>}
          {actions && project.products.map((product) => (
            <button key={product.id} type="button" className={inlineLink} onClick={() => actions.onEditProduct(product)}>
              {project.products.length > 1 ? `Change ${product.name}` : product.unit_price === null ? "Add the price" : "Change"}
            </button>
          ))}
        </>
      ),
      cells: [
        r.priced ? money.plain(r.agreed.net) : dash,
        <span key="received" className="text-income">{money.plain(r.received.net)}</span>,
        r.priced ? money.plain(r.due.net) : dash,
        r.priced ? money.plain(r.expectedSale) : dash,
        r.priced ? difference(r.expectedSale - r.agreed.net, "income") : dash,
      ],
    },
    ...r.groups.filter((group) => group.rows.length > 0).flatMap((group): Line[] => [
      {
        id: group.id,
        kind: "group",
        name: (
          <button
            type="button"
            aria-expanded={open.has(group.id)}
            onClick={() => { setFocused(group.id); onToggle(group.id); }}
            className="-ml-1 inline-flex min-h-9 items-center gap-2 rounded-md pl-1 pr-2 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                "size-3.5 flex-none text-muted-foreground",
                focused === group.id && "transition-transform",
                open.has(group.id) && "rotate-90",
              )}
            />
            {group.label}
          </button>
        ),
        cells: [
          money.plain(group.plan.net),
          <span key="paid" className={group.paid.net > 0 ? "text-expense" : undefined}>{money.plain(group.paid.net)}</span>,
          money.plain(group.left.net),
          money.plain(group.expected),
          difference(group.expected - group.plan.net, "cost"),
        ],
      },
      ...(open.has(group.id) ? group.rows.map(costLine) : []),
    ]),
    {
      id: "costs",
      kind: "total",
      name: "All costs",
      cells: [
        money.plain(r.cost.plan.net), money.plain(r.cost.paid.net), money.plain(r.cost.left.net),
        money.plain(r.cost.expected), difference(r.cost.expected - r.cost.plan.net, "cost"),
      ],
    },
    {
      id: "left",
      kind: "total",
      name: "Left for you",
      cells: r.priced
        ? [
            money.plain(r.plannedProfit), money.signed(r.receivedLessSpent), money.signed(r.due.net - r.cost.left.net),
            money.plain(r.expectedProfit), difference(r.expectedProfit - r.plannedProfit, "income"),
          ]
        : [dash, money.signed(r.receivedLessSpent), dash, dash, dash],
    },
  ];

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-baseline justify-between gap-4 space-y-0 pb-4">
        <CardTitle as="h2" id={headingId}>Plan and actual</CardTitle>
        {vatOn && <span className="text-right text-[12.5px] text-muted-foreground">every figure here leaves VAT out</span>}
      </CardHeader>

      <table aria-labelledby={headingId} className="hidden w-full text-[13.5px] md:table">
        <thead>
          <tr className="border-y border-border bg-sunken text-[11.5px] text-muted-foreground [&>th]:whitespace-nowrap [&>th]:py-2 [&>th]:pl-3 [&>th]:text-right xl:[&>th]:pl-5 [&>th]:font-medium">
            <th scope="col"><span className="sr-only">Item</span></th>
            <th scope="col">Plan</th>
            <th scope="col">So far</th>
            <th scope="col">Still to come</th>
            <th scope="col">Expected at the end</th>
            <th scope="col" className="pr-[var(--card-padding)]">Against the plan</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr
              key={line.id}
              className={cn(
                "border-t border-border/60 first:border-t-0",
                line.kind === "cost" && "bg-sunken text-[13px]",
                line.kind === "total" && "border-border font-semibold",
              )}
            >
              <th
                scope="row"
                className={cn(
                  "py-3 pl-[var(--card-padding)] text-left font-medium",
                  line.kind === "group" && "py-2",
                  line.kind === "cost" && "py-2.5 pl-[calc(var(--card-padding)+1.375rem)] font-normal",
                  line.kind === "total" && "font-semibold",
                )}
              >
                {line.name}
                <Note>{line.note}</Note>
              </th>
              {line.cells.map((cell, index) => (
                <td key={index} className="whitespace-nowrap py-2.5 pl-3 text-right tabular-nums last:pr-[var(--card-padding)] xl:pl-5">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="border-t border-border md:hidden">
        {lines.map((line) => (
          <li
            key={line.id}
            className={cn(
              "border-t border-border/60 px-[var(--card-padding)] py-3 text-[13.5px] first:border-t-0",
              line.kind === "cost" && "bg-sunken pl-9",
              line.kind === "total" && "border-border",
            )}
          >
            <div className={cn("flex items-center justify-between gap-3", line.kind === "total" ? "font-semibold" : "font-medium")}>
              <span className="min-w-0">{line.name}</span>
              <span className="flex-none font-semibold tabular-nums">{line.cells[3]}</span>
            </div>
            <dl className="mt-1.5 grid grid-cols-3 gap-2 text-[12.5px] tabular-nums">
              {(["Plan", "So far", "Still to come"] as const).map((label, index) => (
                <div key={label}>
                  <dt className="text-[11px] text-muted-foreground">{label}</dt>
                  <dd>{line.cells[index]}</dd>
                </div>
              ))}
            </dl>
            <Note>{line.note}</Note>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-normal leading-relaxed text-muted-foreground tabular-nums empty:hidden">
      {children}
    </div>
  );
}

function CostNote({
  row,
  partner,
  money,
  actions,
}: {
  row: ProjectCostRow;
  partner?: ProjectPartnerRow;
  money: ProjectMoney;
  actions?: PlanActions;
}) {
  const { cost, product, plan, paid, left } = row;
  const text = partner ? partnerTerms(partner, money) : costNote(row, money);
  const closable = !partner && !product;
  return (
    <>
      {text && <span>{text}</span>}
      {actions && cost.id !== UNSORTED_COST_ID && (
        <>
          {closable && left.gross > 0 && (
            <button type="button" className={inlineLink} disabled={actions.busy} onClick={() => actions.onSetFinal(cost)}>
              Nothing more to pay
            </button>
          )}
          {closable && cost.is_final && plan.gross > paid.gross && (
            <button type="button" className={inlineLink} disabled={actions.busy} onClick={() => actions.onSetFinal(cost)}>
              Undo
            </button>
          )}
          <button
            type="button"
            className={inlineLink}
            aria-label={`Change ${cost.name}`}
            onClick={() => (product ? actions.onEditProduct(product) : actions.onEditCost(cost))}
          >
            Change
          </button>
        </>
      )}
    </>
  );
}
