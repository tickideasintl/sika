"use client";

import { useState } from "react";
import { refundDue, vatShare } from "@sika/core/invoices";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import { FigureStrip } from "@/components/dashboard/figure-strip";
import {
  amountsBody,
  earlierHint,
  type Hint,
  InvoicePreviewBox,
  spareHint,
  useInvoicePayments,
} from "@/components/dashboard/invoices/invoice-form";
import { PaymentPicker, withoutAmount } from "@/components/dashboard/invoices/payment-picker";
import { FieldError, FormDialog, send, TextField, useSave } from "@/components/dashboard/projects/form-dialog";
import { useApiQuery } from "@/hooks/use-api";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { localDateString } from "@/lib/civil-date";
import {
  amountProblem,
  creditable,
  creditEffect,
  creditProblem,
  noClientReason,
  payable,
  previewClientBalance,
  previewInvoice,
  invoicePlace,
  projectWithPayments,
  sameName,
  typedAmounts,
  typedPence,
  vatInvoice,
} from "@/lib/invoices";
import type { DraftErrors } from "@/lib/project-drafts";
import { projectMoney } from "@/lib/project-text";
import type { ClientBalance } from "@/lib/rebill";
import { formatDate } from "@/lib/utils";
import type { ApiClient, ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";

const money = projectMoney("GBP");

type VatChoice = "same" | "none" | "own";
/** Whether it is for costs billed to the client, which is all that their total holds. */
type BilledChoice = "all" | "none" | "part";

function savedBilled(credit: ApiInvoice | undefined, invoice: ApiInvoice): BilledChoice | null {
  // A project's price is in no client's total, so an invoice for one starts as something else.
  if (!credit) return invoice.project_id ? "none" : null;
  if (credit.billed_costs_amount === null) return null;
  if (credit.billed_costs_amount === 0) return "none";
  return credit.billed_costs_amount === credit.amount ? "all" : "part";
}

const balanceText = ({ outstanding, owedBack }: ClientBalance) =>
  owedBack > 0 ? `you owe them ${money.plain(toMinorUnits(owedBack))}` : money.plain(toMinorUnits(outstanding));

/** Records a credit note against an invoice, or changes one already recorded. */
export function CreditNoteForm({
  books,
  invoice,
  credit,
  onClose,
  onSaved,
}: {
  books: InvoiceBooks;
  /** The invoice it reduces. */
  invoice: ApiInvoice;
  /** The credit note being changed. */
  credit?: ApiInvoice;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const labels = usePartyLabels();
  const [errors, setErrors] = useState<DraftErrors>({});
  const most = creditable(invoice, books.invoices, credit?.id);
  /** The invoice's own share of VAT, as far as what is left to credit allows. */
  const sameVat = (amount: number) => Math.min(
    most.vat, Math.max(amount - (most.amount - most.vat), vatShare(amount, vatInvoice(invoice))),
  );
  const [draft, setDraft] = useState(() => ({
    number: credit?.number ?? "",
    date: credit?.issue_date ?? localDateString(),
    total: credit?.amount.toFixed(2) ?? "",
    vat: (!credit
      ? "same"
      : credit.vat_amount === 0 && invoice.vat_amount > 0
        ? "none"
        : toMinorUnits(credit.vat_amount) === sameVat(toMinorUnits(credit.amount)) ? "same" : "own") as VatChoice,
    ownVat: credit?.vat_amount.toFixed(2) ?? "",
    /** Whether money goes back. Null follows whether the invoice has been overpaid. */
    refunded: credit ? credit.payments.length > 0 || credit.vat_date !== credit.issue_date : null as boolean | null,
    /** The day it went back, while the refund is not matched. Null for the date on the credit note. */
    refundDate: credit && credit.vat_date !== credit.issue_date ? credit.vat_date : null as string | null,
    billed: savedBilled(credit, invoice),
    billedPart: credit?.billed_costs_amount ? credit.billed_costs_amount.toFixed(2) : "",
    picks: {} as Record<string, boolean>,
    amounts: {} as Record<string, string>,
  }));
  const change = (next: Partial<typeof draft>) => {
    setErrors({});
    setDraft((current) => ({ ...current, ...next }));
  };
  const { data: projectData } = useApiQuery<{ project: ApiProject }>(
    invoice.project_id ? `/api/projects/${invoice.project_id}` : null,
  );
  const project = projectData?.project ?? null;

  const sent = invoice.direction === "sent";
  const total = typedPence(draft.total);
  const hasVat = invoice.vat_amount > 0;
  const vat = !hasVat || draft.vat === "none" ? 0 : draft.vat === "own" ? typedPence(draft.ownVat) : sameVat(total);
  const onIt = credit ? vatInvoice(credit).payments : [];
  const refundsOnIt = onIt.reduce((sum, { amount }) => sum + amount, 0);
  const base = {
    id: credit?.id ?? "draft", direction: invoice.direction, credits: invoice.id, amount: total, vat, vatDate: draft.date,
    payments: onIt,
  };
  const others = books.invoices.filter(({ id }) => id !== credit?.id).map(vatInvoice);
  const credited = Math.min(total, Math.max(0, most.amount));
  const goesBack = Math.min(credited - refundsOnIt, refundDue(vatInvoice(invoice), [...others, { ...base, amount: credited }]));

  // ─── The refund ────────────────────────────────────────────────────────────
  const refunded = onIt.length > 0 || (draft.refunded ?? goesBack > 0);
  const { data: listed, loading } = useInvoicePayments({
    direction: invoice.direction, isCredit: true, projectId: invoice.project_id, costId: invoice.cost_id, party: invoice.party,
  });
  const refunds = (listed?.payments ?? []).filter((payment) => !onIt.some(({ id }) => id === payment.id));
  const isPicked = (payment: ApiInvoicePayment) => draft.picks[payment.id] ?? false;
  const picked = refunded ? refunds.filter(isPicked) : [];
  const amounts = typedAmounts(draft.amounts, picked);
  const asksDay = refunded && picked.length === 0 && onIt.length === 0;
  const vatDate = asksDay ? draft.refundDate ?? draft.date : draft.date;

  // ─── What saving would do ──────────────────────────────────────────────────
  const problem = total > 0 ? creditProblem({ amount: total, vat }, most) : null;
  const preview = total > 0 && total >= refundsOnIt && !problem && draft.date && vatDate
    ? previewInvoice({ ...base, vatDate }, picked.map(({ id }) => id), {
        invoices: books.invoices, payments: refunds, startDate: books.vat.start_date, amounts,
      })
    : null;

  // ─── What the client owes ──────────────────────────────────────────────────
  const clientName = sent ? invoice.client_name : null;
  const { data: clientData } = useApiQuery<{ client: ApiClient }>(clientName ? `/api/clients/${invoice.client_id}` : null);
  const billed = draft.billed === null ? null : { all: total, none: 0, part: typedPence(draft.billedPart) }[draft.billed];
  const joining = picked.filter(({ id }) => preview?.matched.has(id));
  const balance = clientData && preview && billed !== null && billed <= total
    // A refund already on their account is billed until it is matched, and the bill is not known here.
    && !joining.some((payment) => payment.client_name)
    ? previewClientBalance(clientData.client, credit ? creditEffect(credit) : null, {
        amount: fromMinorUnits(total),
        billedCosts: fromMinorUnits(billed),
        refunds: [...(credit ? creditEffect(credit).refunds : []), ...joining.map(({ id, date }) => (
          { paymentId: id, date, amount: fromMinorUnits(preview.matched.get(id)!) }
        ))],
      })
    : null;

  const check = () => {
    const found: DraftErrors = {};
    if (!draft.number.trim()) found.number = "Enter the number on the credit note.";
    if (!draft.date) found.date = "Choose a date.";
    if (total === 0) found.total = "Enter the amount.";
    else if (total < refundsOnIt) found.total = `${money.plain(refundsOnIt)} of refunds are on it. Take one off first.`;
    if (problem) found[problem.field] = `${problem.text}.`;
    if (hasVat && draft.vat === "own" && !(draft.ownVat && Number(draft.ownVat) >= 0)) found.vat = "Enter the VAT.";
    if (clientName && draft.billed === null) found.billed = "Choose one.";
    if (clientName && draft.billed === "part") {
      if (billed === 0) found.billedPart = "Enter an amount.";
      else if (billed! > total) found.billedPart = "This cannot be more than the credit note.";
    }
    if (asksDay && !vatDate) found.refundDate = "Choose a date.";
    const taken = books.invoices.some((other) => other.id !== credit?.id && other.credits_invoice_id
      && other.direction === invoice.direction && sameName(other.number, draft.number)
      && (sent || sameName(other.party, invoice.party)));
    if (taken) found.number = "You have already recorded this credit note.";
    if (preview && picked.some(({ id }) => amountProblem(draft.amounts[id], preview.matched.get(id) ?? 0))) {
      found.amounts = "Check how much of each refund is for it.";
    }
    return found;
  };

  const submit = () => {
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) return false;
    const body = {
      party: invoice.party,
      number: draft.number.trim(),
      issueDate: draft.date,
      // Kept in case every refund is taken off again.
      vatDate: refunded ? draft.refundDate || draft.date : draft.date,
      amount: fromMinorUnits(total),
      vatAmount: fromMinorUnits(vat),
      ...(sent && { clientId: invoice.client_id, billedCostsAmount: clientName && billed !== null ? fromMinorUnits(billed) : null }),
      paymentIds: picked.map(({ id }) => id),
      amounts: amountsBody(amounts),
    };
    void save(
      () => credit
        ? send(`/api/invoices/${credit.id}`, "PATCH", body)
        : send("/api/invoices", "POST", { ...body, direction: invoice.direction, creditsInvoiceId: invoice.id }),
      { title: credit ? "Credit note changed" : "Credit note recorded", description: "The VAT page is up to date." },
    ).then((saved) => {
      if (!saved) return;
      onSaved();
      onClose();
    });
    return true;
  };

  const hints: Hint[] = [];
  if (preview) {
    const days = [
      ...[...(credit?.payments ?? []), ...picked].filter(({ id }) => preview.matched.has(id)).map(({ date }) => date),
      ...(preview.left > 0 ? [vatDate] : []),
    ];
    const earlier = days.flatMap((day) => earlierHint(day, books.vat));
    hints.push(...new Map(earlier.map((hint) => [hint.text, hint])).values());
    if (preview.left > 0 && preview.matched.size > 0) {
      hints.push({ text: `${money.plain(preview.left)} of it has no refund, so the VAT in that part comes off on ${formatDate(vatDate)}.` });
    }
    if (refunds.some((payment) => payable(payment) === total && payment.vat_amount && !picked.includes(payment))) {
      hints.push({ warn: "Match the refund if it was for this credit note.", text: "Otherwise its VAT comes off twice." });
    }
    if (!refunded && goesBack > 0) {
      hints.push({
        text: `${sent ? `${invoice.party} has` : "You have"} paid ${money.plain(goesBack)} more than the invoice then asks for. If it paid for another invoice, change the amount on this one and match the rest there.`,
      });
    }
    if (!refunded && project) {
      hints.push({
        text: `${project.name} still expects the full ${sent ? "price" : "cost"}. If it has gone down, change it there too.`,
      });
    }
    if (sent && project && picked.some((payment) => payment.project_id === null)) {
      hints.push({
        text: `The refund is not on ${project.name}, so the profit there does not change. To take it off the profit, use Add cost on the project and choose Already in Sika.`,
      });
    }
    if (balance && balance.next.overCredited > balance.now.overCredited) {
      hints.push({
        warn: `This is more than you have billed ${clientName}.`,
        text: `Credit notes would take off ${money.plain(toMinorUnits(balance.next.overCredited))} more than the costs on their account so far. Check it is for those costs.`,
      });
    }
    if (clientName && billed && asksDay) {
      hints.push({ text: `Until you match the refund, it still comes off what ${clientName} owes.` });
    }
    hints.push(...spareHint(preview, amounts, "credit note"));
  }

  return (
    <FormDialog
      title={credit ? `Change credit note ${credit.number}` : `Record a credit note you ${sent ? "sent" : "received"}`}
      description={`Reduces invoice ${invoice.number} · ${invoice.party}`}
      submit={credit ? "Save changes" : "Record credit note"}
      saving={saving}
      failure={failure}
      canSubmit={!loading}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className="grid grid-cols-2 items-start gap-3">
        <TextField
          label="Credit note number"
          value={draft.number}
          onChange={(number) => change({ number })}
          error={errors.number}
          maxLength={60}
        />
        <TextField label="Date on it" type="date" value={draft.date} onChange={(date) => change({ date })} error={errors.date} />
      </div>
      <TextField
        label={`Amount credited${hasVat ? " with VAT" : ""} (£)`}
        type="money"
        large
        value={draft.total}
        onChange={(next) => change({ total: next })}
        error={errors.total}
        hint={`Up to ${money.plain(Math.max(0, most.amount))}.`}
      />
      {hasVat && (
        <div className="space-y-2.5">
          <ChoiceChips<VatChoice>
            label="VAT on it"
            options={[
              { value: "same", label: "Same rate as the invoice" },
              { value: "none", label: "No VAT" },
              { value: "own", label: "Another amount" },
            ]}
            value={draft.vat}
            onChange={(choice) => change({ vat: choice })}
          />
          {draft.vat === "own" && (
            <TextField
              label="How much of it is VAT (£)"
              type="money"
              value={draft.ownVat}
              onChange={(ownVat) => change({ ownVat })}
              error={errors.vat}
            />
          )}
          {errors.vat && draft.vat !== "own" && <p role="alert" className="text-sm text-destructive">{errors.vat}</p>}
          <div aria-live="polite" className="empty:hidden">
            {total > 0 && !problem && (
              <FigureStrip
                figures={[["Before VAT", money.plain(total - vat)], ["VAT", money.plain(vat)], ["Total", money.plain(total)]]}
              />
            )}
          </div>
        </div>
      )}
      {sent && (clientName ? (
        <div className="space-y-2.5">
          <ChoiceChips<BilledChoice>
            label={`Is it for costs you bill ${clientName}?`}
            options={[{ value: "all", label: "Yes" }, { value: "none", label: "No" }, { value: "part", label: "Part of it" }]}
            value={draft.billed}
            onChange={(choice) => change({ billed: choice })}
          />
          <FieldError>{errors.billed}</FieldError>
          {draft.billed === "part" && (
            <TextField
              label="How much is for those costs (£)"
              type="money"
              value={draft.billedPart}
              onChange={(billedPart) => change({ billedPart })}
              error={errors.billedPart}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Their total only holds costs you bill them{invoice.project_name && `, not the price of ${invoice.project_name}`}.
            A credit for anything else leaves it the same.
          </p>
        </div>
      ) : (
        <p role="note" className="rounded-xl border border-border/60 bg-secondary/40 p-3.5 text-[13px]">
          {noClientReason(invoice, labels.lowerSingular)}
        </p>
      ))}
      {onIt.length === 0 && (
        <ChoiceChips<"no" | "yes">
          label={sent ? "Did you pay money back?" : "Did they pay you back?"}
          options={[{ value: "no", label: "No, it comes off the bill" }, { value: "yes", label: "Yes" }]}
          value={refunded ? "yes" : "no"}
          onChange={(choice) => change({ refunded: choice === "yes" })}
        />
      )}
      {refunded && refunds.length > 0 && (
        <PaymentPicker
          label={sent ? "Money you paid back" : "Money they paid back"}
          payments={refunds}
          invoices={books.invoices}
          projectId={invoice.project_id}
          isPicked={isPicked}
          onToggle={(payment) => change({
            picks: { ...draft.picks, [payment.id]: !isPicked(payment) },
            amounts: withoutAmount(draft.amounts, payment.id),
          })}
          target="credit note"
          matched={preview?.matched}
          amounts={draft.amounts}
          onAmount={({ id }, value) => change({ amounts: { ...draft.amounts, [id]: value } })}
          showProblems={errors.amounts !== undefined}
        />
      )}
      {asksDay ? (
        <TextField
          label="Day the money was paid back"
          type="date"
          value={vatDate}
          onChange={(refundDate) => change({ refundDate })}
          error={errors.refundDate}
          hint="Its VAT comes off on that day. Once the refund is in Sika, match it, and the day it moved is used instead."
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          {refunded ? "Its VAT comes off on the day the money moved." : "Its VAT comes off on the date on the credit note."}
        </p>
      )}
      <InvoicePreviewBox
        owed={toMinorUnits(books.vat.owed)}
        preview={preview}
        project={project}
        nextProject={preview && project && projectWithPayments(
          project, preview, picked, { id: base.id, place: invoicePlace({ ...invoice, credits_invoice_id: invoice.id }) }, books.invoices,
        )}
        client={balance && {
          label: `What ${clientName} owes`,
          value: balanceText(balance.now) === balanceText(balance.next)
            ? `${balanceText(balance.now)}, no change`
            : `${balanceText(balance.now)} → ${balanceText(balance.next)}`,
        }}
        hints={hints}
      />
    </FormDialog>
  );
}
