"use client";

import { useState } from "react";
import Link from "next/link";
import { vatQuarter } from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { splitVat, STANDARD_VAT_BASIS_POINTS } from "@sika/core/vat";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { FigureStrip } from "@/components/dashboard/figure-strip";
import { PaymentPicker, withoutAmount } from "@/components/dashboard/invoices/payment-picker";
import {
  FieldError,
  FormDialog,
  Preview,
  PreviewLine,
  send,
  TextField,
  useSave,
} from "@/components/dashboard/projects/form-dialog";
import { Segmented } from "@/components/dashboard/vat/segmented";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { localDateString } from "@/lib/civil-date";
import {
  amountProblem,
  invoiceFigures,
  type InvoicePreview,
  invoicedSoFar,
  invoiceList,
  previewInvoice,
  invoicePlace,
  partsNote,
  projectWithPayments,
  quarterName,
  sameName,
  typedAmounts,
} from "@/lib/invoices";
import { type DraftErrors, plannedInvoiceVat } from "@/lib/project-drafts";
import { projectProfit } from "@/lib/project-profit";
import { PROJECT_STATUS_LABELS, projectMoney } from "@/lib/project-text";
import { formatDate } from "@/lib/utils";
import { draftVat, savedVatDraft, type VatDraft } from "@/lib/vat";
import type { ApiClient, ApiInvoice, ApiInvoicePayment, ApiProject, ApiProjectSummary, InvoiceDirection } from "@/types";

const NO_PROJECT = "__none__";
const NO_CLIENT = "__none__";
const money = projectMoney("GBP");

/** Fields left null follow the project until someone changes them. */
interface InvoiceDraft {
  direction: InvoiceDirection;
  projectId: string | null;
  costId: string | null;
  /** Used only on no project. Otherwise the project names the client. */
  clientId: string | null;
  party: string | null;
  number: string;
  date: string;
  total: string | null;
  vat: VatDraft | null;
  /** Null while its VAT counts on the invoice date. */
  vatDate: string | null;
  /** Payments ticked or cleared by hand. */
  picks: Record<string, boolean>;
  /** How much of each is for it, when someone has changed that. */
  amounts: Record<string, string>;
}

const FOLLOW = { party: null, total: null, vat: null, picks: {}, amounts: {} };

function savedDraft(invoice: ApiInvoice): InvoiceDraft {
  const vat = savedVatDraft({
    amount: invoice.amount, fee_amount: null, vat_amount: invoice.vat_amount, vat_settlement: false,
  });
  return {
    direction: invoice.direction,
    projectId: invoice.project_id,
    costId: invoice.cost_id,
    clientId: invoice.client_id,
    party: invoice.party,
    number: invoice.number,
    date: invoice.issue_date,
    total: invoice.amount.toFixed(2),
    vat: vat.choice === "all" ? { choice: "own", own: invoice.vat_amount.toFixed(2) } : vat,
    vatDate: invoice.vat_date === invoice.issue_date ? null : invoice.vat_date,
    picks: {},
    amounts: {},
  };
}

/** What a project says its next invoice will be. */
function suggest(project: ApiProject | null, books: InvoiceBooks, { direction, costId }: InvoiceDraft) {
  const nothing = { party: "", total: "", hasPrice: false, planned: null };
  if (!project) return nothing;
  const profit = projectProfit(project);
  const before = invoicedSoFar(books.invoices, { projectId: project.id, direction, costId });
  const rest = (gross: number) => (gross > before ? fromMinorUnits(gross - before).toFixed(2) : "");
  if (direction === "sent") {
    return {
      ...nothing,
      party: project.client_name ?? "",
      total: profit.priced ? rest(profit.agreed.gross) : "",
      hasPrice: profit.priced,
    };
  }
  const partner = profit.partners.find(({ cost }) => cost.id === costId);
  const row = partner ?? profit.groups.flatMap(({ rows }) => rows).find(({ cost }) => cost.id === costId);
  if (!row) return nothing;
  const all = partner
    ? { gross: partner.paid.gross + partner.left.gross, vat: partner.paid.vat + partner.left.vat }
    : row.plan;
  const lastPaid = project.payments.find((payment) => payment.cost_id === costId && payment.type === "expense");
  return {
    party: lastPaid?.payee ?? (partner ? row.cost.name : ""),
    total: row.cost.planned_currency ? "" : rest(all.gross),
    hasPrice: all.gross > 0,
    planned: !row.cost.planned_currency && all.gross > 0 ? { name: row.cost.name, gross: all.gross } : null,
  };
}

/** What saving does to VAT and, on a project, to its profit. */
export function InvoicePreviewBox({
  owed,
  preview,
  project,
  nextProject,
  client,
  hints,
}: {
  /** What there is to set aside now, in pence. */
  owed: number;
  preview: InvoicePreview | null;
  project: ApiProject | null;
  nextProject: ApiProject | null;
  /** What a client owes, before and after. */
  client?: { label: string; value: string } | null;
  hints: Hint[];
}) {
  const change = (from: number, to: number) =>
    from === to ? `${money.plain(from)}, no change` : `${money.plain(from)} → ${money.plain(to)}`;
  const profit = project && projectProfit(project);
  return (
    <Preview>
      <PreviewLine label="VAT to set aside" value={preview ? change(owed, owed + preview.owed) : money.plain(owed)} />
      {profit?.priced && nextProject && (
        <PreviewLine
          label="Expected profit"
          value={change(profit.expectedProfit, projectProfit(nextProject).expectedProfit)}
        />
      )}
      {client && <PreviewLine label={client.label} value={client.value} />}
      {hints.map(({ text, warn }) => (
        <p key={text} className="pt-1.5 text-xs text-muted-foreground tabular-nums">
          {warn && <b className="font-semibold text-obligation">{warn} </b>}
          {text}
        </p>
      ))}
    </Preview>
  );
}

export interface Hint {
  text: string;
  warn?: string;
}

/** Warns when VAT counting on a day belongs to an earlier return, or to the opening amount. */
export function earlierHint(date: string, { start_date: startDate, quarter_ends: ends }: InvoiceBooks["vat"]): Hint[] {
  if (date < startDate) {
    return [{
      text: `It counts before ${formatDate(startDate)}, when Sika starts, so its VAT belongs in your opening amount.`,
    }];
  }
  const quarter = vatQuarter(date, ends);
  if (quarter.end >= vatQuarter(localDateString(), ends).start) return [];
  return [{
    text: `It falls in ${quarterName(quarter)}. If you have already sent that return to HMRC, ask your accountant how to correct it.`,
  }];
}

/**
 * Says when money received before the invoice counts. How much of it is for this invoice
 * then decides the VAT in that quarter, so another unpaid invoice is worth a mention.
 */
export function earlyHint(
  invoice: Pick<ApiInvoice, "id" | "direction" | "party" | "project_id" | "vat_date">,
  picked: readonly ApiInvoicePayment[],
  { matched, spare }: InvoicePreview,
  invoices: readonly ApiInvoice[],
): Hint[] {
  if (invoice.direction !== "sent") return [];
  if (!picked.some(({ id, date }) => matched.has(id) && date < invoice.vat_date)) return [];
  const others = spare === 0 && invoices.some((other) => other.id !== invoice.id && other.direction === "sent"
    && !other.credits_invoice_id && invoiceFigures(other, invoices).left > 0
    && (sameName(other.party, invoice.party) || (invoice.project_id !== null && other.project_id === invoice.project_id)));
  return [{
    text: `Money received before the invoice date has its VAT counted on the day it came in.${
      others ? " If some of it was for another invoice, change the amount above." : ""}`,
  }];
}

/** Says what happens to the part of the ticked payments that does not go on it. */
export function spareHint({ spare }: InvoicePreview, amounts: ReadonlyMap<string, number>, name = "invoice"): Hint[] {
  if (spare <= 0) return [];
  return [{
    text: amounts.size > 0
      ? `${money.plain(spare)} of what you ticked is on no invoice. If it was for another one, match it there too.`
      : `${money.plain(spare)} of what you ticked is more than the ${name}, so it stays on no invoice.`,
  }];
}

/** The amounts to send with a match. */
export const amountsBody = (amounts: ReadonlyMap<string, number>) =>
  Object.fromEntries([...amounts].map(([id, amount]) => [id, fromMinorUnits(amount)]));

/** The payments that could go on an invoice, or the refunds that could go on a credit note. */
export function useInvoicePayments(query: {
  direction: InvoiceDirection;
  isCredit?: boolean;
  projectId: string | null;
  costId: string | null;
  party: string;
  search?: string;
} | null) {
  const params = query && new URLSearchParams({
    direction: query.direction,
    isCredit: String(query.isCredit ?? false),
    projectId: query.projectId ?? "",
    projectCostId: query.costId ?? "",
    party: query.party.trim(),
    search: query.search?.trim() ?? "",
  });
  return useApiQuery<{ payments: ApiInvoicePayment[] }>(params && `/api/invoices/payments?${params}`);
}

/** Records an invoice, or changes one already recorded. */
export function InvoiceForm({
  books,
  invoice,
  direction = "sent",
  project: ownProject,
  onClose,
  onSaved,
}: {
  books: InvoiceBooks;
  /** The invoice being changed. */
  invoice?: ApiInvoice;
  direction?: InvoiceDirection;
  /** Set on a project's own page, where nothing needs choosing. */
  project?: ApiProject;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const labels = usePartyLabels();
  const [errors, setErrors] = useState<DraftErrors>({});
  const [draft, setDraft] = useState<InvoiceDraft>(() => invoice ? savedDraft(invoice) : {
    direction, projectId: ownProject?.id ?? null, costId: null, clientId: null, number: "", date: localDateString(), vatDate: null, ...FOLLOW,
  });
  const change = (next: Partial<InvoiceDraft>) => {
    setErrors({});
    setDraft((current) => ({ ...current, ...next }));
  };
  const fixedProject = ownProject !== undefined && draft.projectId === ownProject.id && !invoice;
  const { data: projectData } = useApiQuery<{ projects: ApiProjectSummary[] }>(fixedProject ? null : "/api/projects");
  const projects = projectData?.projects ?? [];
  const { data: chosen } = useApiQuery<{ project: ApiProject }>(
    draft.projectId && draft.projectId !== ownProject?.id ? `/api/projects/${draft.projectId}` : null,
  );
  const project = draft.projectId === null
    ? null
    : draft.projectId === ownProject?.id
      ? ownProject
      : chosen?.project.id === draft.projectId ? chosen.project : null;

  // ─── What the empty fields stand for ───────────────────────────────────────
  const sent = draft.direction === "sent";
  const costs = project?.costs ?? [];
  const costId = sent || !project ? null : draft.costId ?? (costs.length === 1 ? costs[0].id : null);
  const cost = costs.find(({ id }) => id === costId) ?? null;
  const importVat = cost?.vat_mode === "amount";
  const suggested = suggest(project, books, { ...draft, costId });
  const { data: clientData } = useApiQuery<{ clients: ApiClient[] }>(sent && draft.projectId === null ? "/api/clients" : null);
  const clientId = sent && draft.projectId === null ? draft.clientId : null;
  const clients = (clientData?.clients ?? []).filter(({ id, is_active: active }) => active || id === clientId);
  const linked = clients.find(({ id }) => id === clientId) ?? null;
  const party = draft.party ?? (suggested.party || (linked?.name ?? ""));
  const total = draft.total ?? suggested.total;
  const vat = draft.vat ?? (project && suggested.hasPrice
    ? plannedInvoiceVat(project, projectProfit(project), costId, total)
    : { choice: "standard" as const, own: "" });
  const client = sent && project?.client_name && (draft.party === null || sameName(draft.party, project.client_name))
    ? project.client_name
    : null;
  const vatDate = draft.vatDate ?? draft.date;

  // ─── Payments that could be for it ─────────────────────────────────────────
  const ready = (draft.projectId === null || project !== null) && (sent || !project || cost !== null) && !importVat;
  const lookupParty = useDebounce(party, 250);
  const { data: listed, loading } = useInvoicePayments(ready
    ? { direction: draft.direction, projectId: draft.projectId, costId, party: lookupParty }
    : null);
  const isOwn = (payment: ApiInvoicePayment) => draft.projectId !== null && payment.project_id === draft.projectId;
  const candidates = ready
    ? (listed?.payments ?? []).filter((payment) =>
        (!isOwn(payment) || payment.project_cost_id === costId)
        && !invoice?.payments.some(({ id }) => id === payment.id))
    : [];
  const isPicked = (payment: ApiInvoicePayment) => draft.picks[payment.id] ?? (!invoice && isOwn(payment));
  const picked = candidates.filter(isPicked);
  const amounts = typedAmounts(draft.amounts, picked);

  // ─── What saving would do ──────────────────────────────────────────────────
  const amount = Number(total);
  const checkedVat = draftVat(vat, { amount: total });
  const vatAmount = "error" in checkedVat ? null : checkedVat.vatAmount;
  const matched = (invoice?.payments ?? []).reduce((sum, payment) => sum + toMinorUnits(payment.matched), 0);
  const amountKnown = amount > 0 && toMinorUnits(amount.toFixed(2)) >= matched && vatAmount !== null;
  const preview = ready && amountKnown && draft.date && vatDate
    ? previewInvoice({
        id: invoice?.id ?? "draft",
        direction: draft.direction,
        credits: null,
        amount: toMinorUnits(amount.toFixed(2)),
        vat: toMinorUnits(vatAmount),
        vatDate,
        payments: (invoice?.payments ?? []).map((payment) => ({ id: payment.id, amount: toMinorUnits(payment.matched) })),
      }, picked.map(({ id }) => id), {
        invoices: books.invoices, payments: candidates, startDate: books.vat.start_date, amounts,
      })
    : null;

  const counts = {
    id: invoice?.id ?? "draft",
    name: project?.name ?? linked?.name ?? null,
    place: invoicePlace({
      direction: draft.direction, credits_invoice_id: null, project_id: draft.projectId, cost_id: costId, client_id: clientId,
    }),
  };

  const check = () => {
    const found: DraftErrors = {};
    if (draft.projectId && !project) found.project = "The project has not loaded yet.";
    if (!sent && project && !cost) found.cost = "Choose what it is for.";
    if (importVat) found.cost = "Record it on the payment.";
    if (!party.trim()) found.party = "Enter a name.";
    if (!draft.number.trim()) found.number = "Enter the number on the invoice.";
    if (!draft.date) found.date = "Choose a date.";
    if (!(amount > 0)) found.total = "Enter the total.";
    else if (toMinorUnits(amount.toFixed(2)) < matched) {
      found.total = `${money.plain(matched)} of payments are on it. Take one off first.`;
    }
    if (amount > 0 && "error" in checkedVat) found.vat = `${checkedVat.error.replace("the payment", "the total")}.`;
    if (draft.vatDate !== null && !draft.vatDate) found.vatDate = "Choose a date.";
    const taken = books.invoices.some((other) => other.id !== invoice?.id && !other.credits_invoice_id
      && other.direction === draft.direction && sameName(other.number, draft.number)
      && (sent || sameName(other.party, party)));
    if (taken) found.number = "You have already recorded this invoice.";
    if (preview && picked.some(({ id }) => amountProblem(draft.amounts[id], preview.matched.get(id) ?? 0))) {
      found.amounts = "Check how much of each payment is for it.";
    }
    return found;
  };

  const submit = () => {
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) return false;
    const body = {
      projectId: draft.projectId,
      projectCostId: costId,
      clientId,
      party: party.trim(),
      number: draft.number.trim(),
      issueDate: draft.date,
      vatDate: draft.vatDate,
      amount,
      vatAmount,
      paymentIds: picked.map(({ id }) => id),
      amounts: amountsBody(amounts),
    };
    void save(
      () => invoice
        ? send(`/api/invoices/${invoice.id}`, "PATCH", body)
        : send("/api/invoices", "POST", { ...body, direction: draft.direction }),
      invoice
        ? { title: "Invoice changed", description: "The VAT page is up to date." }
        : { title: "Invoice recorded", description: "It counts towards VAT only. No income or cost was added." },
    ).then((saved) => {
      if (!saved) return;
      onSaved();
      onClose();
    });
    return true;
  };

  const hints: Hint[] = [];
  if (preview) {
    hints.push(...earlierHint(vatDate, books.vat));
    hints.push(...earlyHint(
      { id: invoice?.id ?? "draft", direction: draft.direction, party, project_id: draft.projectId, vat_date: vatDate },
      picked, preview, books.invoices,
    ));
    if (preview.left > 0 && candidates.some((payment) => isOwn(payment) && !isPicked(payment) && payment.vat_amount)) {
      hints.push({ warn: "Tick the payment if it was for this invoice.", text: "Otherwise its VAT counts twice." });
    }
    hints.push(...spareHint(preview, amounts));
    // The part of a payment already on the invoice moves with it.
    for (const payment of [...(invoice?.payments ?? []), ...picked].filter(({ id }) => preview.matched.has(id))) {
      const note = partsNote(payment, preview, counts, books.invoices);
      if (note) hints.push({ text: note });
    }
    const { planned } = suggested;
    if (planned && toMinorUnits(amount.toFixed(2)) > planned.gross) {
      hints.push({
        text: `The plan for ${planned.name} is ${money.plain(planned.gross)}. Change the plan if the price has gone up.`,
      });
    }
  }

  const nextClientId = project ? project.client_id : clientId;
  const credits = books.invoices.filter((row) => invoice && row.credits_invoice_id === invoice.id);
  if (invoice && sent && (draft.projectId === null || project) && nextClientId !== invoice.client_id && credits.length > 0) {
    hints.push(nextClientId
      ? {
          warn: `Open ${invoiceList(credits)} next.`,
          text: `Say how much is for costs you bill ${project?.client_name ?? linked?.name ?? `the ${labels.lowerSingular}`}. Until then, what they owe does not go down.`,
        }
      : { text: `Without a ${labels.lowerSingular}, ${invoiceList(credits)} will not lower what anyone owes.` });
  }

  const title = invoice
    ? `Change invoice ${invoice.number}`
    : sent ? "Record an invoice you sent" : "Record an invoice you received";
  return (
    <FormDialog
      title={title}
      description={`${project?.name ?? "Not on a project"}${client ? ` · for ${client}` : ""}`}
      submit={invoice ? "Save changes" : "Record invoice"}
      saving={saving}
      failure={failure}
      canSubmit={!importVat && !(ready && loading)}
      onSubmit={submit}
      onClose={onClose}
    >
      {!invoice && !ownProject && (
        <Segmented<InvoiceDirection>
          label="Direction"
          hideLabel
          options={[{ value: "sent", label: "I sent it" }, { value: "received", label: "I received it" }]}
          value={draft.direction}
          onChange={(next) => change({ direction: next, costId: null, ...FOLLOW })}
        />
      )}
      {!fixedProject && (projects.length > 0 || draft.projectId) && (
        <div className="space-y-1.5">
          <Label htmlFor="invoice-project">Project</Label>
          <Select
            value={draft.projectId ?? NO_PROJECT}
            onValueChange={(value) => change({
              projectId: value === NO_PROJECT ? null : value,
              costId: null,
              picks: {},
              amounts: {},
              // What an invoice already says stays as it is.
              ...(!invoice && FOLLOW),
            })}
          >
            <SelectTrigger id="invoice-project"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_PROJECT}>No project</SelectItem>
              {projects.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}{item.status !== "active" && ` (${PROJECT_STATUS_LABELS[item.status].toLowerCase()})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError>{errors.project}</FieldError>
        </div>
      )}
      {!sent && project && (costs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This project has no costs yet. Use Add cost on the project first, under Expected later if you have not paid it.
        </p>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="invoice-cost">What it is for</Label>
          <Select
            value={costId ?? ""}
            onValueChange={(value) => change({ costId: value, picks: {}, amounts: {}, ...(!invoice && FOLLOW) })}
          >
            <SelectTrigger id="invoice-cost" aria-invalid={errors.cost ? true : undefined}>
              <SelectValue placeholder="Choose one" />
            </SelectTrigger>
            <SelectContent>
              {costs.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <FieldError>{errors.cost}</FieldError>
        </div>
      ))}
      {importVat ? (
        <p className="rounded-xl border border-border/60 bg-secondary/40 p-3.5 text-[13px]">
          <b className="font-semibold">Import VAT does not go on an invoice.</b> You reclaim it with HMRC&apos;s import
          VAT certificate (C79), not the courier&apos;s bill. Record it on the payment with Add cost, as you do now.
        </p>
      ) : (
        <>
          {sent && draft.projectId === null && clientData && (clients.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="invoice-client">{labels.singular} (optional)</Label>
              <Select
                value={clientId ?? NO_CLIENT}
                onValueChange={(value) => change({ clientId: value === NO_CLIENT ? null : value })}
              >
                <SelectTrigger id="invoice-client" aria-describedby="invoice-client-help"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CLIENT}>Not linked</SelectItem>
                  {clients.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <p id="invoice-client-help" className="text-xs text-muted-foreground">
                Link it so that a credit note can lower what they owe. The invoice itself does not change their total.
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              To link it to a {labels.lowerSingular}, add one under{" "}
              <Link href="/dashboard/clients" className="font-medium text-foreground underline underline-offset-4">{labels.plural}</Link> first.
            </p>
          ))}
          {sent && project && (
            <p className="text-xs text-muted-foreground">
              {project.client_name
                ? `Linked to ${project.client_name} through the project.`
                : `Not linked to a ${labels.lowerSingular}. Choose one on the project to link it.`}
            </p>
          )}
          {!client && (
            <TextField
              label={sent ? "Who you sent it to" : "Who it is from"}
              value={party}
              onChange={(next) => change({ party: next })}
              error={errors.party}
              maxLength={200}
            />
          )}
          <div className="grid grid-cols-2 items-start gap-3">
            <TextField
              label="Invoice number"
              value={draft.number}
              onChange={(number) => change({ number })}
              error={errors.number}
              maxLength={60}
            />
            <TextField
              label="Invoice date"
              type="date"
              value={draft.date}
              onChange={(date) => change({ date })}
              error={errors.date}
            />
          </div>
          <TextField
            label="Total with VAT (£)"
            type="money"
            large
            value={total}
            onChange={(next) => change({ total: next })}
            error={errors.total}
          />
          <div className="space-y-2.5">
            <ChoiceChips
              label="VAT on it"
              options={[
                { value: "standard", label: `${(vat.basisPoints ?? STANDARD_VAT_BASIS_POINTS) / 100}% included` },
                { value: "none", label: "No VAT" },
                { value: "own", label: "Another amount" },
              ]}
              value={vat.choice}
              onChange={(choice) => change({ vat: { ...vat, choice } })}
            />
            {vat.choice === "own" && (
              <TextField
                label="How much of it is VAT (£)"
                type="money"
                value={vat.own}
                onChange={(own) => change({ vat: { ...vat, own } })}
                error={errors.vat}
              />
            )}
            <div aria-live="polite" className="empty:hidden">
              {amount > 0 && vatAmount !== null && (
                <FigureStrip
                  figures={[
                    ["Before VAT", money.plain(toMinorUnits(amount.toFixed(2)) - toMinorUnits(vatAmount))],
                    ["VAT", money.plain(toMinorUnits(vatAmount))],
                    ["Total", money.plain(toMinorUnits(amount.toFixed(2)))],
                  ]}
                />
              )}
            </div>
          </div>
          {draft.vatDate === null ? (
            <p className="text-xs text-muted-foreground">
              Its VAT counts on the invoice date.{" "}
              <button
                type="button"
                className="rounded font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => change({ vatDate: draft.date })}
              >
                Use another day
              </button>
            </p>
          ) : (
            <TextField
              label="Count its VAT on"
              type="date"
              value={draft.vatDate}
              onChange={(next) => change({ vatDate: next })}
              error={errors.vatDate}
              hint={sent
                ? "If you finished or delivered the work more than 14 days before you invoiced, use the day you finished."
                : "If it reached you in a later VAT quarter than its date, use the day you got it."}
            />
          )}
          {candidates.length > 0 && (
            <PaymentPicker
              label={sent ? "Money already received for it" : "Already paid towards it"}
              payments={candidates}
              invoices={books.invoices}
              projectId={draft.projectId}
              isPicked={isPicked}
              onToggle={(payment) => change({
                picks: { ...draft.picks, [payment.id]: !isPicked(payment) },
                amounts: withoutAmount(draft.amounts, payment.id),
              })}
              matched={preview?.matched}
              amounts={draft.amounts}
              onAmount={({ id }, value) => change({ amounts: { ...draft.amounts, [id]: value } })}
              showProblems={errors.amounts !== undefined}
            />
          )}
          <p className="text-xs text-muted-foreground">
            {sent
              ? "Only record a VAT invoice. A quote or a pro-forma does not count."
              : "Only enter VAT you can reclaim, and keep the VAT invoice. An overseas supplier's invoice has no UK VAT, so you can leave it out."}
          </p>
          <InvoicePreviewBox
            owed={toMinorUnits(books.vat.owed)}
            preview={preview}
            project={project}
            nextProject={preview && project && projectWithPayments(project, preview, picked, counts, books.invoices)}
            hints={hints}
          />
        </>
      )}
    </FormDialog>
  );
}
