"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, FolderKanban, MoreHorizontal, Plus, TrendingUp } from "lucide-react";
import { EmptyState, StatTile } from "@/components/dashboard/panel";
import { InvoiceDialogs, type OpenInvoiceDialog } from "@/components/dashboard/invoices/invoice-dialogs";
import { InvoicesCard } from "@/components/dashboard/invoices/invoices-card";
import { PartChecks } from "@/components/dashboard/invoices/part-checks";
import { EditCostDialog } from "@/components/dashboard/projects/cost-dialog";
import { send, useSave } from "@/components/dashboard/projects/form-dialog";
import { MovePaymentDialog } from "@/components/dashboard/projects/move-payment-dialog";
import { PaymentDialog } from "@/components/dashboard/projects/payment-dialog";
import { PlanTable } from "@/components/dashboard/projects/plan-table";
import { useProjectMoney, useVatOn } from "@/components/dashboard/projects/price-fields";
import { ProductDialog } from "@/components/dashboard/projects/product-dialog";
import { PartnersCard, PaymentsCard, UnitCard, VatCard } from "@/components/dashboard/projects/project-cards";
import { EditProjectDialog } from "@/components/dashboard/projects/project-dialog";
import { VatBasisQuestion } from "@/components/dashboard/vat/vat-basis-question";
import { useVatSettingsOffered } from "@/components/dashboard/vat/vat-settings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/workspace-context";
import { useApiQuery } from "@/hooks/use-api";
import { useInvoices } from "@/hooks/use-invoices";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { useToast } from "@/hooks/use-toast";
import { invoicesOn } from "@/lib/invoices";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import { type ProjectProfit, projectProfit } from "@/lib/project-profit";
import { percent, PROJECT_STATUS_LABELS, type ProjectMoney } from "@/lib/project-text";
import { cn } from "@/lib/utils";
import type {
  ApiProject,
  ApiProjectCost,
  ApiProjectDefaults,
  ApiProjectPayment,
  ApiProjectProduct,
  ProjectCostGroup,
  ProjectStatus,
} from "@/types";

type OpenDialog =
  | { kind: "cost" | "income" | "edit" | "delete" | "cancel" }
  | { kind: "product"; product: ApiProjectProduct | null }
  | { kind: "edit-cost"; cost: ApiProjectCost }
  | { kind: "move"; payment: ApiProjectPayment };

/** Money types keep their own colours, so the bar uses steps of the one that means spending. */
const GROUP_FILL: Record<ProjectCostGroup, string> = {
  samples: "bg-expense/40",
  production: "bg-expense/80",
  shipping: "bg-expense",
  partners: "bg-expense-chart-4",
  other: "bg-expense/60",
};

function explain(r: ProjectProfit, money: ProjectMoney, vatOn: boolean, status: ProjectStatus): string {
  if (!r.priced) return `Add a sale price to see the profit. Costs are expected to be ${money.plain(r.cost.expected)}.`;
  if (status === "cancelled") {
    return `This project is cancelled, so this is what was received less what was spent${vatOn ? ", before VAT" : ""}.`;
  }
  if (r.expectedProfit < 0) {
    return `Costs are expected to be ${money.plain(-r.expectedProfit)} more than the ${money.plain(r.expectedSale)} sale. The plan was ${
      r.plannedProfit < 0 ? "a loss" : "a profit"} of ${money.plain(Math.abs(r.plannedProfit))}.`;
  }
  const difference = r.expectedProfit - r.plannedProfit;
  return `${r.margin === null ? "" : `${percent(r.margin)} of the ${money.plain(r.expectedSale)} sale${vatOn ? ", before VAT" : ""}. `}${
    difference === 0
      ? "That is what you planned."
      : `You planned ${r.plannedProfit < 0 ? "a loss of " : ""}${money.plain(Math.abs(r.plannedProfit))}, so this is ${money.plain(Math.abs(difference))} ${difference < 0 ? "less" : "more"}.`}`;
}

function Headline({ profit: r, status }: { profit: ProjectProfit; status: ProjectStatus }) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const loss = r.priced && r.expectedProfit < 0;
  const parts = [
    ...r.groups.filter((group) => group.expected > 0)
      .map((group) => ({ label: group.label, value: group.expected, fill: GROUP_FILL[group.id] })),
    ...(r.priced && r.expectedProfit > 0
      ? [{ label: "Your profit", value: r.expectedProfit, fill: "bg-foreground" }]
      : []),
  ];
  return (
    <section className="rounded-[20px] border border-border/70 bg-card p-5 sm:p-6">
      <h2 className="text-[13px] text-muted-foreground">
        {status === "cancelled" ? (loss ? "Loss" : "Profit") : loss ? "Expected loss" : "Expected profit"}
      </h2>
      <p
        className={cn(
          "mt-2 font-display text-4xl font-semibold leading-tight tracking-[-0.03em] tabular-nums sm:text-[46px]",
          loss && "text-expense",
        )}
      >
        {r.priced ? money.plain(Math.abs(r.expectedProfit)) : "No price yet"}
      </p>
      <p className="mt-2.5 max-w-[62ch] text-sm text-muted-foreground tabular-nums">{explain(r, money, vatOn, status)}</p>
      {parts.length > 0 && (
        <>
          <div aria-hidden className="mt-5 flex h-3 gap-0.5 overflow-hidden rounded-full bg-track">
            {parts.map((part) => (
              <div key={part.label} className={cn("min-w-[3px] basis-0", part.fill)} style={{ flexGrow: part.value }} />
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-[18px] gap-y-2 text-[12.5px]">
            {parts.map((part) => (
              <li key={part.label} className="flex items-center gap-[7px]">
                <span aria-hidden className={cn("size-[9px] rounded-[3px]", part.fill)} />
                <span className="text-muted-foreground">{part.label}</span>
                <b className="font-semibold tabular-nums">{money.plain(part.value)}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Four across on a wide screen and two on a phone, where the figures need to be smaller. */
const tileFigure = "text-[21px] sm:text-[26px]";

function Tiles({ profit: r, status }: { profit: ProjectProfit; status: ProjectStatus }) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const inside = [
    r.cost.left.vat ? `${money.plain(r.cost.left.vat)} VAT` : "",
    r.sharesLeft ? `${money.plain(r.sharesLeft)} in profit shares` : "",
  ].filter(Boolean).join(" and ");
  const nothingMore = "nothing more is expected";
  return (
    <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
      <StatTile
        label="Received less spent"
        value={money.signed(r.receivedLessSpent)}
        tone={tileFigure}
        note={`${money.plain(r.received.net)} in, ${money.plain(r.cost.paid.net)} out${vatOn ? ", before VAT" : ""}`}
      />
      <StatTile
        label="Client still to pay"
        value={r.priced ? money.plain(r.due.gross) : "–"}
        tone={tileFigure}
        note={status === "cancelled"
          ? nothingMore
          : !r.priced
            ? "no price agreed"
            : r.due.gross === 0
              ? "paid in full"
              : r.due.vat
                ? `includes ${money.plain(r.due.vat)} VAT`
                : vatOn ? "no VAT on it" : `of ${money.plain(r.agreed.gross)} agreed`}
      />
      <StatTile
        label="You still have to pay"
        value={money.plain(r.cost.left.gross)}
        tone={cn(tileFigure, r.cost.left.gross > 0 && "text-obligation")}
        note={status === "cancelled"
          ? nothingMore
          : r.cost.left.gross === 0 ? "everything is paid" : inside ? `includes ${inside}` : "to finish the job"}
      />
      {r.unit ? (
        <StatTile
          label={r.unit.profit < 0 ? "Loss per unit" : "Profit per unit"}
          value={money.plain(Math.abs(r.unit.profit))}
          tone={cn(tileFigure, r.unit.profit < 0 && "text-expense")}
          note={`on a ${money.plain(r.unit.price.net)} price${vatOn ? " before VAT" : ""}`}
        />
      ) : (
        <StatTile
          label="Margin"
          value={!r.priced || r.margin === null ? "–" : percent(r.margin)}
          tone={tileFigure}
          note="expected profit ÷ sale"
        />
      )}
    </div>
  );
}

export function ProjectPage({ projectId }: { projectId: string }) {
  const router = useRouter();
  const labels = usePartyLabels();
  const { toast } = useToast();
  const { activeWorkspace } = useWorkspace();
  const canEdit = activeWorkspace !== null && activeWorkspace.role !== "viewer";
  const { data, error, refresh: refreshProject } = useApiQuery<{ project: ApiProject; defaults: ApiProjectDefaults }>(
    `/api/projects/${projectId}`,
  );
  const { books, refresh: refreshInvoices } = useInvoices();
  const canAnswerVat = useVatSettingsOffered();
  const [invoiceDialog, setInvoiceDialog] = useState<OpenInvoiceDialog | null>(null);
  const refresh = () => {
    refreshProject();
    refreshInvoices();
  };
  const { saving, failure, save } = useSave();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [open, setOpen] = useState<ReadonlySet<ProjectCostGroup>>(new Set(["production"]));

  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refreshProject);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refreshProject);
  }, [refreshProject]);
  useEffect(() => {
    if (failure) toast({ title: "Not saved", description: failure, variant: "destructive" });
  }, [failure, toast]);

  const project = data?.project;
  const profit = useMemo(() => project && projectProfit(project), [project]);

  if (error && !project) {
    return (
      <Card>
        <EmptyState
          icon={FolderKanban}
          title="This project could not be loaded"
          description={error}
          action={
            <div className="flex justify-center gap-2">
              <Button type="button" variant="outline" onClick={refresh}>Try again</Button>
              <Button asChild variant="outline"><Link href="/dashboard/projects">All projects</Link></Button>
            </div>
          }
        />
      </Card>
    );
  }
  if (!project || !profit) {
    return (
      <div className="flex flex-col gap-[18px]" aria-busy>
        <Skeleton className="h-16 max-w-sm rounded-xl" />
        <Skeleton className="h-56 rounded-[20px]" />
        <Skeleton className="h-28 rounded-2xl" />
        <Skeleton className="h-80 rounded-[18px]" />
      </div>
    );
  }

  const close = () => setDialog(null);
  const setGroupOpen = (group: ProjectCostGroup, next?: boolean) => setOpen((current) => {
    const groups = new Set(current);
    if (next ?? !groups.has(group)) groups.add(group);
    else groups.delete(group);
    return groups;
  });
  const setStatus = async (status: ProjectStatus, title: string) => {
    if (await save(() => send(`/api/projects/${project.id}`, "PATCH", { status }), { title, description: project.name })) refresh();
  };
  const remove = async () => {
    const removed = await save(() => send(`/api/projects/${project.id}`, "DELETE"), {
      title: "Project deleted", description: "Its payments are still in Transactions.",
    });
    if (removed) router.push("/dashboard/projects");
  };
  const setFinal = async (cost: ApiProjectCost) => {
    const saved = await save(
      () => send(`/api/projects/${project.id}/costs/${cost.id}`, "PATCH", { isFinal: !cost.is_final }),
      { title: cost.is_final ? "Opened again" : "Marked as finished", description: cost.name },
    );
    if (saved) refresh();
  };

  return (
    <div className="flex flex-col gap-[18px] pb-4">
      <header className="flex flex-col justify-between gap-4 min-[860px]:flex-row min-[860px]:items-end">
        <div className="min-w-0">
          <Link
            href="/dashboard/projects"
            className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            Projects
          </Link>
          <h1 className="mt-1.5 break-words font-display text-[25px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[31px]">
            {project.name}
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-2.5 text-sm text-muted-foreground">
            {project.client_id ? (
              <span>
                For{" "}
                <Link href={`/dashboard/clients/${project.client_id}`} className="underline-offset-4 hover:text-foreground hover:underline">
                  {project.client_name}
                </Link>
              </span>
            ) : `No ${labels.lowerSingular} yet`}
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-foreground">
              {PROJECT_STATUS_LABELS[project.status]}
            </span>
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-none items-center gap-2">
            <Button type="button" size="lg" variant="outline" className="flex-1 sm:flex-none" onClick={() => setDialog({ kind: "income" })}>
              <TrendingUp />
              Money in
            </Button>
            <Button type="button" size="lg" className="flex-1 sm:flex-none" onClick={() => setDialog({ kind: "cost" })}>
              <Plus />
              Add cost
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="icon" className="size-11 flex-none" aria-label="More for this project">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDialog({ kind: "edit" })}>Edit project</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDialog({ kind: "product", product: null })}>
                  Add something to sell
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {project.status === "active" ? (
                  <>
                    <DropdownMenuItem disabled={saving} onSelect={() => void setStatus("finished", "Marked as finished")}>
                      Mark as finished
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "cancel" })}>Cancel project</DropdownMenuItem>
                  </>
                ) : (
                  <DropdownMenuItem disabled={saving} onSelect={() => void setStatus("active", "Opened again")}>
                    Open again
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className="text-destructive" onSelect={() => setDialog({ kind: "delete" })}>
                  Delete project
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>

      <Headline profit={profit} status={project.status} />
      <Tiles profit={profit} status={project.status} />
      <PartChecks projectId={project.id} canEdit={canEdit} onSaved={refresh} />
      {books && (
        <InvoicesCard books={books} projectId={project.id} canEdit={canEdit} onOpen={setInvoiceDialog} />
      )}
      {canAnswerVat && <VatBasisQuestion onChosen={refresh} />}
      <PlanTable
        project={project}
        profit={profit}
        open={open}
        onToggle={(group) => setGroupOpen(group)}
        actions={canEdit
          ? {
              busy: saving,
              onEditCost: (cost) => setDialog({ kind: "edit-cost", cost }),
              onEditProduct: (product) => setDialog({ kind: "product", product }),
              onSetFinal: (cost) => void setFinal(cost),
            }
          : undefined}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-[18px] xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-[18px]">
          {profit.unit && <UnitCard unit={profit.unit} />}
          <PaymentsCard
            projectId={project.id}
            payments={project.payments}
            profit={profit}
            invoices={books?.invoices}
            onMove={canEdit ? (payment) => setDialog({ kind: "move", payment }) : undefined}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-[18px]">
          <VatCard profit={profit} cancelled={project.status === "cancelled"} byInvoice={books !== undefined} />
          <PartnersCard profit={profit} cancelled={project.status === "cancelled"} />
          {project.notes && (
            <Card>
              <CardHeader><CardTitle as="h2">Notes</CardTitle></CardHeader>
              <CardContent><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{project.notes}</p></CardContent>
            </Card>
          )}
        </div>
      </div>

      {(dialog?.kind === "cost" || dialog?.kind === "income") && (
        <PaymentDialog
          project={project}
          defaults={data.defaults}
          kind={dialog.kind}
          books={books}
          onClose={close}
          onSaved={(group) => { if (group) setGroupOpen(group, true); refresh(); }}
        />
      )}
      {dialog?.kind === "edit" && <EditProjectDialog project={project} onClose={close} onSaved={refresh} />}
      {dialog?.kind === "product" && (
        <ProductDialog project={project} product={dialog.product} onClose={close} onSaved={refresh} />
      )}
      {dialog?.kind === "edit-cost" && (
        <EditCostDialog project={project} cost={dialog.cost} onClose={close} onSaved={refresh} />
      )}
      {dialog?.kind === "move" && (
        <MovePaymentDialog
          project={project}
          payment={dialog.payment}
          invoices={invoicesOn(books?.invoices ?? [], dialog.payment.id).filter((invoice) => invoice.project_id === project.id)}
          onClose={close}
          onSaved={refresh}
        />
      )}
      {books && (
        <InvoiceDialogs
          open={invoiceDialog}
          books={books}
          project={project}
          canEdit={canEdit}
          onOpen={setInvoiceDialog}
          onSaved={refresh}
        />
      )}
      <ConfirmDialog
        open={dialog?.kind === "cancel"}
        onOpenChange={(next) => { if (!next) close(); }}
        title="Cancel this project?"
        description="Sika stops expecting money from the client or bills to pay, and profit shares fall to zero. Payments already made stay. You can open it again."
        confirmText="Cancel project"
        cancelText="Keep it"
        onConfirm={() => void setStatus("cancelled", "Project cancelled")}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(next) => { if (!next) close(); }}
        title={`Delete ${project.name}?`}
        description={`Its plan, prices and partner terms go for good. Its payments stay in Transactions, no longer on a project.${
          books?.invoices.some((invoice) => invoice.project_id === project.id)
            ? " Its invoices stay on the VAT page, because their VAT is still owed."
            : ""}`}
        confirmText="Delete project"
        variant="destructive"
        onConfirm={() => void remove()}
      />
    </div>
  );
}
