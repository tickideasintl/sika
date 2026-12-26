"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Download,
  Edit2,
  FileText,
  Loader2,
  Mail,
  Repeat,
  Trash2,
} from "lucide-react";
import { useWorkspace } from "@/contexts/workspace-context";
import { apiFetch, apiFetchBlob, useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { useToast } from "@/hooks/use-toast";
import { useVatStartDate } from "@/hooks/use-vat";
import type { ApiClient, ApiClientCredit, ApiClientService, ApiProjectSummary, TransactionType } from "@/types";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { formatSignedAmount, paymentTone } from "@/lib/money-type";
import { addsVatToCost } from "@/lib/rebill";
import { PROJECT_STATUS_LABELS } from "@/lib/project-text";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PartChecks } from "@/components/dashboard/invoices/part-checks";
import { EmptyState, StatTile } from "@/components/dashboard/panel";
import { ClientFormFields, type ClientFormData } from "./client-form-fields";
import { RebillModeBadge } from "./rebill-mode-badge";

interface ClientActivity {
  id: string;
  /** The part that is for this client. */
  amount: number;
  whole_amount: number;
  date: string;
  type: TransactionType;
  is_refund: boolean;
  category: string;
  notes: string | null;
}

/** What to look at before relying on the figures or sending a statement. */
function VatChecks({ checks }: { checks: ApiClient["vat_checks"] }) {
  const labels = usePartyLabels();
  const { undecided, unchecked, reclaimed } = checks;
  if (undecided + unchecked + reclaimed === 0) return null;
  const count = (value: number, one: string) => `${value} ${one}${value === 1 ? "" : "s"}`;
  return (
    <div className="space-y-1.5 rounded-xl border border-border/60 bg-secondary/40 px-4 py-3 text-sm">
      <p className="font-medium">Check the VAT</p>
      {unchecked > 0 && (
        <p>
          Nobody has checked the VAT in {count(unchecked, "payment")}, so {unchecked === 1 ? "it counts" : "they count"} as
          having none.{" "}
          <Link href="/dashboard/vat" className="underline underline-offset-2">Open the VAT page</Link>
        </p>
      )}
      {undecided > 0 && (
        <p>
          {count(undecided, "cost")} {undecided === 1 ? "does" : "do"} not say whether you add VAT, so the{" "}
          {labels.lowerSingular} is billed without any. Edit the outgoing or the transaction to choose.
        </p>
      )}
      {reclaimed > 0 && (
        <p>
          {count(reclaimed, "cost")} passed on with no VAT {reclaimed === 1 ? "has" : "have"} VAT marked to reclaim, which
          HMRC does not allow. Set {reclaimed === 1 ? "that payment" : "those payments"} to No VAT.
        </p>
      )}
    </div>
  );
}

/** Each credit note sent to them, and what it does to what they owe. */
function CreditNotes({ client, credits }: { client: ApiClient; credits: ApiClientCredit[] }) {
  if (credits.length === 0) return null;
  const effect = ({ amount, billed_costs_amount: billed, refunded, refunded_billed_costs: counted }: ApiClientCredit) => {
    if (billed === null) return "Does not say what it is for, so it is not counted";
    if (billed === 0) return "Not for costs you bill them, so it is not counted";
    return [
      billed < amount && `${formatCurrency(billed)} of it is for costs you bill them`,
      refunded > 0 && `${formatCurrency(refunded)} paid back${counted < refunded ? ` (${counted > 0 ? formatCurrency(counted) : "none"} of that for those costs)` : ""}`,
    ].filter(Boolean).join(", ");
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Credit notes</CardTitle>
        <p className="text-xs text-muted-foreground">
          They lower what {client.name} owes, except for any part you paid back.{" "}
          <Link href="/dashboard/vat" className="underline underline-offset-2">See them on the VAT page</Link>
        </p>
      </CardHeader>
      <CardContent className="p-0">
        {client.over_credited > 0 && (
          <p role="note" className="mx-5 mb-4 rounded-xl border border-obligation/60 bg-obligation-surface p-3.5 text-[13px] tabular-nums sm:mx-6">
            <b className="font-semibold">
              Credit notes take off {formatCurrency(client.over_credited)} more than you have billed them.
            </b>{" "}
            Check that they are for costs you bill them. If they are, the rest comes off the next cost.
          </p>
        )}
        <ul className="divide-y divide-border/60">
          {credits.map((credit) => (
            <li key={credit.id} className="flex items-start justify-between gap-4 px-5 py-3.5 sm:px-6">
              <div className="min-w-0">
                <p className="break-words text-[13px] font-medium">Credit note {credit.number}</p>
                <p className="mt-1 break-words text-xs text-muted-foreground tabular-nums">
                  {[formatDate(credit.date), `invoice ${credit.invoice_number}`, effect(credit)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <p className={cn("flex-none text-[13px] font-semibold tabular-nums", !credit.billed_costs_amount && "text-muted-foreground")}>
                −{formatCurrency(credit.amount)}
              </p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

interface ClientDetailResponse {
  client: ApiClient;
  services: ApiClientService[];
  credits: ApiClientCredit[];
  projects: ApiProjectSummary[];
  activity: ClientActivity[];
  activity_total: number;
}

export function ClientDetail({ clientId }: { clientId: string }) {
  const labels = usePartyLabels();
  const vatOn = useVatStartDate() !== null;
  const { activeWorkspace } = useWorkspace();
  const canEdit = activeWorkspace !== null && activeWorkspace.role !== "viewer";
  const router = useRouter();
  const { toast } = useToast();
  const { data, loading, error, refresh } = useApiQuery<ClientDetailResponse>(
    `/api/clients/${clientId}`,
  );

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isStatementOpen, setIsStatementOpen] = useState(false);
  const [statementScope, setStatementScope] = useState<"all" | "custom">("all");
  const [statementFrom, setStatementFrom] = useState("");
  const [statementTo, setStatementTo] = useState("");
  const [downloadingStatement, setDownloadingStatement] = useState(false);
  const [formData, setFormData] = useState<ClientFormData>({
    name: "",
    contactEmail: "",
    notes: "",
  });

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || data === undefined) {
    return (
      <Card>
        <CardContent className="py-8 text-center">
          <p className="text-sm text-muted-foreground">
            {error ?? `Failed to load this ${labels.lowerSingular}.`}
          </p>
          <Button variant="outline" size="sm" className="mt-3" onClick={refresh}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const { client, services, credits, projects, activity } = data;
  const outstanding = client.not_yet_recovered > 0;
  const owedBack = client.owed_back > 0;
  const creditedNow = Math.max(0, client.credited - client.refunded);
  const hiddenActivity = data.activity_total - activity.length;

  const openEdit = () => {
    setFormData({
      name: client.name,
      contactEmail: client.contact_email ?? "",
      notes: client.notes ?? "",
    });
    setIsEditOpen(true);
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch(`/api/clients/${clientId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name.trim(),
          contactEmail: formData.contactEmail.trim() || null,
          notes: formData.notes.trim() || null,
        }),
      });
      toast({ title: "Saved", description: "Details updated" });
      setIsEditOpen(false);
      refresh();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const warning =
      services.length > 0
        ? `Delete ${client.name}? Their ${services.length} recurring ${
            services.length === 1 ? "cost stays" : "costs stay"
          } in your outgoings and become your own overhead.`
        : `Delete ${client.name}? Any money already recorded stays in the ledger.`;
    if (!confirm(warning)) return;

    try {
      await apiFetch(`/api/clients/${clientId}`, { method: "DELETE" });
      toast({ title: "Deleted", description: `${client.name} removed` });
      router.push("/dashboard/clients");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to delete";
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const handleDownloadStatement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      statementScope === "custom" &&
      statementFrom &&
      statementTo &&
      statementFrom > statementTo
    ) {
      toast({
        title: "Invalid date range",
        description: "Start date must be on or before end date.",
        variant: "destructive",
      });
      return;
    }

    setDownloadingStatement(true);
    try {
      const params = new URLSearchParams();
      if (statementScope === "custom") {
        if (statementFrom) params.set("from", statementFrom);
        if (statementTo) params.set("to", statementTo);
      }
      const query = params.toString();
      const url = `/api/clients/${clientId}/statement.pdf${query ? `?${query}` : ""}`;
      const blob = await apiFetchBlob(url);
      const slug =
        client.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48) || "person";
      const today = new Date().toISOString().slice(0, 10);
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = `${slug}-statement-${today}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      setIsStatementOpen(false);
      toast({ title: "Statement ready", description: "PDF downloaded" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to download statement";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setDownloadingStatement(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/dashboard/clients"
          className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          {labels.plural}
        </Link>
        <div className="mt-1.5 flex flex-col gap-3 min-[860px]:flex-row min-[860px]:items-end min-[860px]:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-[25px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[31px]">
              {client.name}
            </h1>
            {client.contact_email && (
              <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
                <Mail className="size-3.5" />
                {client.contact_email}
              </p>
            )}
          </div>
          <div className="flex flex-none flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsStatementOpen(true)}
            >
              <FileText className="mr-2 size-3.5" />
              Statement PDF
            </Button>
            <Button variant="outline" size="sm" onClick={openEdit}>
              <Edit2 className="mr-2 size-3.5" />
              Edit
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="text-destructive hover:text-destructive"
              aria-label={`Delete ${client.name}`}
              onClick={handleDelete}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      </div>

      {/*
        The anchor figure is whichever question is live: money still owed if
        there is any, otherwise what the relationship has been worth. Both are
        stated in words as well as figures — neither reads by colour alone.
      */}
      <div className="rounded-[20px] border border-border/70 bg-card p-6">
        <p className="text-xs text-muted-foreground">
          {outstanding ? "Not yet recovered" : owedBack ? "You owe them" : client.margin >= 0 ? "Margin to date" : "Behind by"}
        </p>
        <p
          className={`mt-2 font-display text-[34px] font-semibold leading-none tracking-[-0.03em] tabular-nums sm:text-[44px] ${
            outstanding || owedBack ? "text-obligation" : ""
          }`}
        >
          {formatCurrency(
            outstanding ? client.not_yet_recovered : owedBack ? client.owed_back : Math.abs(client.margin),
          )}
        </p>
        <p className="mt-3 max-w-prose text-sm text-muted-foreground">
          {outstanding
            ? `${
                client.expected_vat > 0
                  ? "This is what they still owe you for costs you paid, with VAT."
                  : "You have paid this out on their behalf and it has not come back yet."
              } ${formatCurrency(client.received)} received against ${formatCurrency(
                client.expected_recovery,
              )} expected${client.expected_vat > 0 ? `, ${formatCurrency(client.expected_vat)} of it VAT` : ""}${
                creditedNow > 0 ? `, less ${formatCurrency(creditedNow)} of credit notes` : ""
              }.`
            : owedBack
              ? `They had already paid this when credit notes took ${formatCurrency(creditedNow)} off what they owe. Pay it back and match the refund to the credit note, or leave it to come off their next cost.`
            : client.margin >= 0
              ? `${formatCurrency(client.received)} received, ${formatCurrency(
                  client.fronted,
                )} paid out on their behalf.`
              : client.fronted > client.received
                ? `They have cost more than they have paid: ${formatCurrency(
                    client.fronted,
                  )} out against ${formatCurrency(client.received)} in.`
                : `${formatCurrency(client.received)} received, ${formatCurrency(
                    client.fronted,
                  )} paid out on their behalf, but some of what they paid is VAT.`}
          {!outstanding && !owedBack && client.expected_vat > 0 && " The margin leaves VAT out."}
        </p>
      </div>

      {vatOn && <VatChecks checks={client.vat_checks} />}
      <PartChecks clientId={client.id} canEdit={canEdit} onSaved={refresh} />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile
          label="Fronted"
          value={formatCurrency(client.fronted)}
          tone="text-expense"
        />
        <StatTile
          label="Received"
          value={formatCurrency(client.received)}
          tone="text-income"
        />
        <StatTile
          label="Per month"
          value={formatCurrency(client.monthly_fronted)}
          note={`${services.length} recurring ${services.length === 1 ? "service" : "services"}`}
        />
      </div>

      <CreditNotes client={client} credits={credits} />

      {projects.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Projects</CardTitle>
            <p className="text-xs text-muted-foreground">
              Kept apart from the figures above and from the statement.{vatOn && " Amounts include VAT."}
            </p>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y divide-border/60">
              {projects.map((project) => (
                <li key={project.id}>
                  <Link
                    href={`/dashboard/projects/${project.id}`}
                    className="block px-5 py-3.5 transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                  >
                    <span className="flex items-baseline justify-between gap-4">
                      <span className="min-w-0 truncate text-[13px] font-medium">{project.name}</span>
                      <span className="flex-none text-xs text-muted-foreground">{PROJECT_STATUS_LABELS[project.status]}</span>
                    </span>
                    <dl className="mt-2 grid grid-cols-3 gap-2 text-[13px] tabular-nums">
                      {([
                        ["Agreed", project.is_priced ? project.agreed_with_vat : null],
                        ["Received", project.received_with_vat],
                        ["Still to pay", project.is_priced ? project.client_to_pay_with_vat : null],
                      ] as const).map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-xs text-muted-foreground">{label}</dt>
                          <dd className="font-semibold">{value === null ? "–" : formatCurrency(value)}</dd>
                        </div>
                      ))}
                    </dl>
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Services carried for them</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {services.length === 0 ? (
            <EmptyState
              icon={Repeat}
              title="Nothing carried yet"
              description={`Attach a recurring outgoing to this ${labels.lowerSingular} to track what you pay on their behalf.`}
              action={
                <Button variant="outline" size="sm" asChild>
                  <Link href="/dashboard/outgoings">Go to outgoings</Link>
                </Button>
              }
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {services.map((service) => (
                <li
                  key={service.id}
                  className="flex items-start justify-between gap-4 px-5 py-3.5 sm:px-6"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium">{service.name}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <RebillModeBadge mode={service.rebill_mode} vatMode={service.rebill_vat_mode} />
                      {service.vendor && <span>via {service.vendor}</span>}
                      <span>day {service.day_of_month}</span>
                      {!service.is_active && <span>· paused</span>}
                    </p>
                  </div>
                  <div className="flex-none text-right">
                    <p className="text-[13px] font-semibold tabular-nums text-expense">
                      {formatCurrency(service.amount)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                      {addsVatToCost(service.rebill_mode, {
                        vatMode: service.rebill_vat_mode,
                        vatRateBasisPoints: service.rebill_vat_rate_basis_points,
                      })
                        ? `bills cost plus ${(service.rebill_vat_rate_basis_points ?? 0) / 100}% VAT`
                        : service.expected_per_cycle === null
                        ? "no separate charge"
                        : `bills ${formatCurrency(service.expected_per_cycle)}`}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle>Attributed activity</CardTitle>
          {hiddenActivity > 0 && (
            <span className="text-[12.5px] text-muted-foreground tabular-nums">
              latest {activity.length} of {data.activity_total}
            </span>
          )}
        </CardHeader>
        <CardContent className="p-0">
          {activity.length === 0 ? (
            <EmptyState
              icon={Repeat}
              title="No transactions attributed"
              description={`Tag a transaction to this ${labels.lowerSingular} to see it here.`}
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {activity.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 sm:px-6"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium">
                      {row.category}
                      {row.is_refund && <span className="ml-2 text-xs font-normal text-muted-foreground">Refund</span>}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatDate(row.date)}
                      {row.amount < row.whole_amount && ` · part of a ${formatCurrency(row.whole_amount)} payment`}
                      {row.notes && ` · ${row.notes}`}
                    </p>
                  </div>
                  <p
                    className={cn(
                      "flex-none text-[13px] font-semibold tabular-nums",
                      paymentTone(row).text,
                    )}
                  >
                    {formatSignedAmount(row.type, row.amount)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {client.notes && (
        <Card>
          <CardHeader>
            <CardTitle>Notes</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-wrap text-sm text-muted-foreground">
              {client.notes}
            </p>
          </CardContent>
        </Card>
      )}

      <Dialog open={isStatementOpen} onOpenChange={setIsStatementOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Download statement PDF</DialogTitle>
            <DialogDescription>
              Export a shareable statement for {client.name} with charges, payments
              received, and running balance.
              {vatOn && " It says it is not a VAT invoice."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleDownloadStatement} className="space-y-4">
            {vatOn && <VatChecks checks={client.vat_checks} />}
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={statementScope === "all" ? "default" : "outline"}
                size="sm"
                className="h-10"
                onClick={() => setStatementScope("all")}
              >
                All history
              </Button>
              <Button
                type="button"
                variant={statementScope === "custom" ? "default" : "outline"}
                size="sm"
                className="h-10"
                onClick={() => setStatementScope("custom")}
              >
                Date range
              </Button>
            </div>
            {statementScope === "custom" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="statement-from">From</Label>
                  <Input
                    id="statement-from"
                    type="date"
                    value={statementFrom}
                    onChange={(e) => setStatementFrom(e.target.value)}
                    className="h-11"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="statement-to">To</Label>
                  <Input
                    id="statement-to"
                    type="date"
                    value={statementTo}
                    onChange={(e) => setStatementTo(e.target.value)}
                    className="h-11"
                  />
                </div>
              </div>
            )}
            <div className="flex gap-2 pt-2">
              <Button
                type="submit"
                className="h-11 flex-1"
                disabled={downloadingStatement}
              >
                {downloadingStatement ? (
                  <>
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <Download className="mr-2 size-4" />
                    Download PDF
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => setIsStatementOpen(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit {labels.lowerSingular}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleEdit} className="space-y-4">
            <ClientFormFields
              formData={formData}
              labels={labels}
              onChange={(updates) => setFormData((prev) => ({ ...prev, ...updates }))}
            />
            <div className="flex gap-2 pt-2">
              <Button type="submit" className="flex-1" disabled={saving}>
                {saving ? "Saving..." : "Save changes"}
              </Button>
              <Button type="button" variant="outline" onClick={() => setIsEditOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
