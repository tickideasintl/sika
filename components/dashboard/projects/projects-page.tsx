"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, FolderKanban, Percent, Plus, Search } from "lucide-react";
import { toMinorUnits } from "@sika/core/money";
import { EmptyState, StatTile } from "@/components/dashboard/panel";
import { PageHeader } from "@/components/dashboard/page-header";
import { useProjectMoney, useVatOn } from "@/components/dashboard/projects/price-fields";
import { NewProjectDialog } from "@/components/dashboard/projects/project-dialog";
import { Segmented } from "@/components/dashboard/vat/segmented";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import { percent, PROJECT_STATUS_LABELS } from "@/lib/project-text";
import { cn } from "@/lib/utils";
import type { ApiProjectSummary, ApiVatPosition } from "@/types";

type Filter = "active" | "finished" | "all";
type Amount = {
  [Key in keyof ApiProjectSummary]: ApiProjectSummary[Key] extends number ? Key : never
}[keyof ApiProjectSummary];

const pence = (amount: number) => Math.sign(amount) * toMinorUnits(Math.abs(amount).toFixed(2));
const isLoss = (project: ApiProjectSummary) => project.is_priced && project.expected_profit < 0;

function StatusTag({ project }: { project: ApiProjectSummary }) {
  const tag = isLoss(project)
    ? { label: "Loss", tone: "bg-expense-surface text-expense" }
    : project.status === "active"
      ? null
      : { label: PROJECT_STATUS_LABELS[project.status], tone: "bg-secondary" };
  return tag && <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", tag.tone)}>{tag.label}</span>;
}

/** The way to the VAT page, with the figure a deposit makes easy to forget. */
function VatStrip() {
  const money = useProjectMoney();
  const { data, refresh } = useApiQuery<{ vat: ApiVatPosition | null }>("/api/vat");
  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refresh);
  }, [refresh]);
  const vat = data?.vat;
  if (!vat) return null;
  return (
    <Link
      href="/dashboard/vat"
      className="flex items-center gap-3 rounded-[14px] border border-border/70 bg-card px-4 py-3 transition-colors hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Percent className="size-[18px] flex-none text-obligation" />
      <span className="min-w-0 flex-1">
        <b className="block text-sm font-semibold tabular-nums">
          {vat.owed < 0 ? "HMRC owes you, roughly" : "Set aside for VAT, roughly"}: {money.plain(Math.abs(pence(vat.owed)))}
        </b>
        <span className="block text-xs text-muted-foreground">
          Across the business, not only projects ·{" "}
          {vat.unchecked_count === 0
            ? "every payment checked"
            : `${vat.unchecked_count} ${vat.unchecked_count === 1 ? "payment" : "payments"} to check`}
        </span>
      </span>
      <ChevronRight className="size-4 flex-none text-muted-foreground" />
    </Link>
  );
}

const tileFigure = "text-[21px] sm:text-[26px]";

function ProjectList({ projects }: { projects: ApiProjectSummary[] }) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const labels = usePartyLabels();
  const priced = projects.filter((project) => project.is_priced);
  const unpriced = projects.length - priced.length;
  const total = (key: Amount) => priced.reduce((sum, project) => sum + pence(project[key]), 0);
  const show = (project: ApiProjectSummary, key: Amount) => money.plain(pence(project[key]));
  const sale = total("sale");
  const profit = total("expected_profit");
  const owed = total("you_to_pay_with_vat");
  const owedVat = total("you_to_pay_vat");
  const dueVat = total("client_to_pay_vat");
  const withVat = vatOn && <><br />with VAT</>;

  const notes = (
    <>
      {vatOn && (
        <p>
          Sale, cost and profit leave VAT out. What is still to pay includes it, because that is what moves through the
          bank.
        </p>
      )}
      {unpriced > 0 && (
        <p>
          Totals leave out {unpriced} {unpriced === 1 ? "project that has" : "projects that have"} no sale price yet.
        </p>
      )}
      <p>
        Everyone in this workspace can see your costs and profit, so do not invite {labels.lowerPlural} or partners to
        it.
      </p>
    </>
  );

  return (
    <>
      <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
        <StatTile
          label={profit < 0 ? "Expected loss" : "Expected profit"}
          value={money.plain(Math.abs(profit))}
          tone={cn(tileFigure, profit < 0 && "text-expense")}
          note={sale > 0
            ? `${percent((profit / sale) * 100)} of ${money.plain(sale)} in sales${vatOn ? ", before VAT" : ""}`
            : "no sales yet"}
        />
        <StatTile
          label={`${labels.plural} still to pay`}
          value={money.plain(total("client_to_pay_with_vat"))}
          tone={tileFigure}
          note={dueVat ? `includes ${money.plain(dueVat)} VAT` : "on agreed prices"}
        />
        <StatTile
          label="You still have to pay"
          value={money.plain(owed)}
          tone={cn(tileFigure, owed > 0 && "text-obligation")}
          note={owedVat ? `includes ${money.plain(owedVat)} VAT` : "to suppliers and partners"}
        />
        <StatTile
          label="Received less spent"
          value={money.signed(total("received_less_spent"))}
          tone={tileFigure}
          note={vatOn ? "VAT taken out, not profit yet" : "not profit yet"}
        />
      </div>

      {vatOn && <VatStrip />}

      <Card className="hidden overflow-hidden xl:block">
        <table className="w-full text-[13.5px]">
          <thead>
            <tr className="border-b border-border bg-sunken text-[11.5px] text-muted-foreground [&>th]:px-2.5 [&>th]:py-2.5 [&>th]:text-right [&>th]:font-medium">
              <th scope="col" className="!pl-[18px] !text-left">Project</th>
              <th scope="col">Sale</th>
              <th scope="col">Expected cost</th>
              <th scope="col">Expected profit</th>
              <th scope="col">{labels.singular} still to pay{withVat}</th>
              <th scope="col">You still to pay{withVat}</th>
              <th scope="col" className="!pr-[18px]">Received less spent</th>
            </tr>
          </thead>
          <tbody className="[&_td]:whitespace-nowrap [&_td]:px-2.5 [&_td]:py-3 [&_td]:text-right [&_td]:tabular-nums [&_td:last-child]:pr-[18px]">
            {projects.map((project) => (
              <tr key={project.id} className="relative border-b border-border/60 transition-colors hover:bg-secondary/40">
                <th scope="row" className="py-3 pl-[18px] pr-2.5 text-left font-normal">
                  <Link
                    href={`/dashboard/projects/${project.id}`}
                    title={project.name}
                    className="block max-w-[230px] truncate font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                  >
                    {project.name}
                  </Link>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    {project.client_name ?? `No ${labels.lowerSingular} yet`}
                    <StatusTag project={project} />
                  </span>
                </th>
                <td>{project.is_priced ? show(project, "sale") : <span className="text-muted-foreground">No price yet</span>}</td>
                <td>{show(project, "expected_cost")}</td>
                <td>
                  <b className={cn("font-semibold", isLoss(project) && "text-expense")}>
                    {project.is_priced ? show(project, "expected_profit") : "–"}
                  </b>
                  {project.is_priced && project.sale > 0 && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {percent((project.expected_profit / project.sale) * 100)} margin
                    </span>
                  )}
                </td>
                <td>{project.is_priced ? show(project, "client_to_pay_with_vat") : "–"}</td>
                <td>{show(project, "you_to_pay_with_vat")}</td>
                <td>{money.signed(pence(project.received_less_spent))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="font-semibold [&_td]:whitespace-nowrap [&_td]:px-2.5 [&_td]:py-3 [&_td]:text-right [&_td]:tabular-nums [&_td:last-child]:pr-[18px]">
            <tr>
              <th scope="row" className="pl-[18px] text-left font-semibold">Total</th>
              <td>{money.plain(sale)}</td>
              <td>{money.plain(total("expected_cost"))}</td>
              <td>{money.plain(profit)}</td>
              <td>{money.plain(total("client_to_pay_with_vat"))}</td>
              <td>{money.plain(owed)}</td>
              <td>{money.signed(total("received_less_spent"))}</td>
            </tr>
          </tfoot>
        </table>
        <div className="space-y-2.5 px-[18px] pb-4 pt-1 text-xs text-muted-foreground">{notes}</div>
      </Card>

      <div className="space-y-2.5 xl:hidden">
        <ul className="space-y-2.5">
          {projects.map((project) => (
            <li key={project.id}>
              <Link
                href={`/dashboard/projects/${project.id}`}
                className="block rounded-[18px] border border-border/70 bg-card p-4 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate font-display text-[15px] font-semibold tracking-[-0.015em]">{project.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {project.client_name ?? `No ${labels.lowerSingular} yet`}
                    </span>
                  </span>
                  <span className="flex-none"><StatusTag project={project} /></span>
                </span>
                <dl className="mt-3.5 grid grid-cols-3 gap-2.5 border-t border-border/60 pt-3 text-[13.5px] tabular-nums">
                  <div>
                    <dt className="text-xs text-muted-foreground">Expected profit</dt>
                    <dd className={cn("font-semibold", isLoss(project) && "text-expense")}>
                      {project.is_priced ? show(project, "expected_profit") : "No price yet"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{labels.singular} to pay</dt>
                    <dd className="font-semibold">{project.is_priced ? show(project, "client_to_pay_with_vat") : "–"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">You to pay</dt>
                    <dd className="font-semibold">{show(project, "you_to_pay_with_vat")}</dd>
                  </div>
                </dl>
              </Link>
            </li>
          ))}
        </ul>
        <div className="space-y-2 px-1 text-xs text-muted-foreground">{notes}</div>
      </div>
    </>
  );
}

export function ProjectsPage() {
  const router = useRouter();
  const { activeWorkspace } = useWorkspace();
  const canEdit = activeWorkspace !== null && activeWorkspace.role !== "viewer";
  const labels = usePartyLabels();
  const { data, error, refresh } = useApiQuery<{ projects: ApiProjectSummary[] }>("/api/projects");
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refresh);
  }, [refresh]);

  const projects = data?.projects;
  const wanted = query.trim().toLowerCase();
  const shown = (projects ?? []).filter((project) =>
    (filter === "all" || project.status === filter) &&
    `${project.name} ${project.client_name ?? ""}`.toLowerCase().includes(wanted));
  const newProject = canEdit && (
    <Button type="button" size="lg" onClick={() => setCreating(true)} disabled={!projects}>
      <Plus />
      New project
    </Button>
  );

  return (
    <div className="flex flex-col gap-[18px] pb-4">
      <PageHeader kicker="Money in & out" title="Projects" actions={<>{newProject}</>} />

      {error && !projects ? (
        <Card>
          <EmptyState
            icon={FolderKanban}
            title="Projects could not be loaded"
            description={error}
            action={<Button type="button" variant="outline" onClick={refresh}>Try again</Button>}
          />
        </Card>
      ) : !projects ? (
        <>
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-80 rounded-[18px]" />
        </>
      ) : projects.length === 0 ? (
        <Card>
          <EmptyState
            icon={FolderKanban}
            title="No projects yet"
            description={`Use a project for a job with a price, to see what you will make on it. A bill you pass on to a ${labels.lowerSingular} belongs in Outgoings.`}
          />
        </Card>
      ) : (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="sm:w-72">
              <Segmented<Filter>
                label="Show"
                hideLabel
                options={[
                  { value: "active", label: "Active" },
                  { value: "finished", label: "Finished" },
                  { value: "all", label: "All" },
                ]}
                value={filter}
                onChange={setFilter}
              />
            </div>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                className="h-[50px] rounded-xl pl-10"
                placeholder={`Search projects or ${labels.lowerPlural}`}
                aria-label={`Search projects or ${labels.lowerPlural}`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>
          {shown.length > 0 ? (
            <ProjectList projects={shown} />
          ) : (
            <Card>
              <EmptyState
                icon={FolderKanban}
                title="No projects match"
                description="Try another name, or show all projects."
                action={
                  <Button type="button" variant="outline" size="sm" onClick={() => { setFilter("all"); setQuery(""); }}>
                    Show all projects
                  </Button>
                }
              />
            </Card>
          )}
        </>
      )}

      {creating && projects && (
        <NewProjectDialog
          projects={projects}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/dashboard/projects/${id}`)}
        />
      )}
    </div>
  );
}
