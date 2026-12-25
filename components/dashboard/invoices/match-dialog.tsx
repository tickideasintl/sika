"use client";

import { useState } from "react";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { amountsBody, earlyHint, InvoicePreviewBox, spareHint, useInvoicePayments } from "@/components/dashboard/invoices/invoice-form";
import { PaymentPicker, withoutAmount } from "@/components/dashboard/invoices/payment-picker";
import { FieldError, FormDialog, send, TextField, useSave } from "@/components/dashboard/projects/form-dialog";
import { useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import {
  amountProblem,
  invoiceFigures,
  invoiceName,
  invoicePlace,
  partsNote,
  previewInvoice,
  previewResize,
  projectWithPayments,
  typedAmounts,
  typedPence,
  vatInvoice,
} from "@/lib/invoices";
import { projectMoney } from "@/lib/project-text";
import { formatDate } from "@/lib/utils";
import type { ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";

const money = projectMoney("GBP");

/** Puts payments already in Sika on an invoice, or refunds on a credit note. */
export function MatchDialog({
  books,
  invoice,
  paymentId,
  onClose,
  onSaved,
}: {
  books: InvoiceBooks;
  invoice: ApiInvoice;
  /** The payment to start with, when someone began from it. */
  paymentId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const [search, setSearch] = useState("");
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [chosen, setChosen] = useState<ApiInvoicePayment[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const isCredit = invoice.credits_invoice_id !== null;
  const place = {
    direction: invoice.direction, isCredit, projectId: invoice.project_id, costId: invoice.cost_id, party: invoice.party,
  };
  const offered = useInvoicePayments(place);
  const wanted = useDebounce(search.trim(), 250);
  const found = useInvoicePayments(wanted ? { ...place, search: wanted } : null);
  const { data: projectData } = useApiQuery<{ project: ApiProject }>(
    invoice.project_id ? `/api/projects/${invoice.project_id}` : null,
  );
  const project = projectData?.project ?? null;

  const { left } = invoiceFigures(invoice, books.invoices);
  const isPicked = (payment: ApiInvoicePayment) => picks[payment.id] ??
    (paymentId
      ? payment.id === paymentId
      // A refund could be for any credit note, and the wrong one moves its VAT, so none is ticked at first.
      : !isCredit && invoice.project_id !== null && payment.project_id === invoice.project_id);
  const own = offered.data?.payments ?? [];
  // A payment ticked in one search stays in the list during the next.
  const payments = [...new Map([
    ...[...own, ...chosen].filter((payment) => !wanted || isPicked(payment)),
    ...(wanted ? found.data?.payments ?? [] : []),
  ].filter((payment) => !invoice.payments.some(({ id }) => id === payment.id)).map((row) => [row.id, row] as const)).values()];
  const picked = payments.filter(isPicked);
  const amounts = typedAmounts(typed, picked);
  const preview = picked.length > 0
    ? previewInvoice({ ...vatInvoice(invoice), vatDate: isCredit ? invoice.issue_date : invoice.vat_date }, picked.map(({ id }) => id), {
        invoices: books.invoices, payments, startDate: books.vat.start_date, amounts,
      })
    : null;

  const submit = () => {
    if (picked.length === 0) {
      setError("Choose a payment.");
      return false;
    }
    if (preview && picked.some(({ id }) => amountProblem(typed[id], preview.matched.get(id) ?? 0))) {
      setError(`Check how much of each payment is for this ${target}.`);
      return false;
    }
    void save(
      () => send(`/api/invoices/${invoice.id}/payments`, "POST", {
        paymentIds: picked.map(({ id }) => id), amounts: amountsBody(amounts),
      }),
      picked.length > 1
        ? { title: "Payments matched", description: "They are still the same payments, and their VAT counts once." }
        : { title: "Payment matched", description: "It is still one payment, and its VAT counts once." },
    ).then((saved) => {
      if (!saved) return;
      onSaved();
      onClose();
    });
    return true;
  };

  const sent = invoice.direction === "sent";
  const target = isCredit ? "credit note" : "invoice";
  const listError = offered.error ?? found.error;
  const early = preview && !isCredit ? earlyHint(invoice, picked, preview, books.invoices) : [];
  const counts = { id: invoice.id, place: invoicePlace(invoice), name: invoice.project_name ?? invoice.client_name };
  const partNotes = preview
    ? picked.filter(({ id }) => preview.matched.has(id)).flatMap((payment) => partsNote(payment, preview, counts, books.invoices) ?? [])
    : [];
  const hints = preview
    ? [
        {
          text: isCredit
            ? `Its VAT comes off on the day the money moved.${
                preview.left > 0
                  ? ` ${money.plain(preview.left)} of it has no refund, so the VAT in that part comes off on ${formatDate(invoice.issue_date)}.`
                  : ""}`
            : `${money.plain(preview.left)} will be left on the invoice.${
                preview.owed === 0 && early.length === 0 ? " The invoice already counts this VAT." : ""}`,
        },
        ...early,
        ...spareHint(preview, amounts, target),
        ...partNotes.map((text) => ({ text })),
      ]
    : [];
  return (
    <FormDialog
      title={isCredit ? "Match a refund" : "Match a payment"}
      description={`${invoiceName(invoice)} · ${invoice.party} · ${money.plain(left)} ${isCredit ? "with no refund" : "left"}`}
      submit={`Match ${isCredit ? "refund" : "payment"}${picked.length > 1 ? "s" : ""}`}
      saving={saving}
      failure={failure}
      canSubmit={!offered.loading}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField
        label="Find another payment"
        placeholder="Search by name, category or note"
        value={search}
        onChange={setSearch}
      />
      {payments.length > 0 ? (
        <PaymentPicker
          label={isCredit
            ? sent ? "Money you paid back" : "Money they paid back"
            : sent ? "Money received with no invoice" : "Payments with no invoice"}
          payments={payments}
          invoices={books.invoices}
          projectId={invoice.project_id}
          isPicked={isPicked}
          onToggle={(payment) => {
            setError(undefined);
            setPicks((current) => ({ ...current, [payment.id]: !isPicked(payment) }));
            setChosen((current) => [...current.filter(({ id }) => id !== payment.id), payment]);
            setTyped((current) => withoutAmount(current, payment.id));
          }}
          target={target}
          matched={preview?.matched}
          amounts={typed}
          onAmount={({ id }, value) => {
            setError(undefined);
            setTyped((current) => ({ ...current, [id]: value }));
          }}
          showProblems={error !== undefined}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {listError ?? (offered.loading || found.loading && wanted
            ? "Loading…"
            : wanted
              ? "No payments match."
              : `Nothing to match yet. ${
                  isCredit
                    ? "Add the refund in Transactions when the money moves, or search for it above."
                    : invoice.project_id
                    ? `Use ${sent ? "Money in" : "Add cost"} on the project when it is paid.`
                    : "Add it in Transactions when it is paid, or search for it above."}`)}
        </p>
      )}
      <FieldError>{error}</FieldError>
      <InvoicePreviewBox
        owed={toMinorUnits(books.vat.owed)}
        preview={preview}
        project={project}
        nextProject={preview && project && projectWithPayments(project, preview, picked, counts, books.invoices)}
        hints={hints}
      />
    </FormDialog>
  );
}

/** Changes how much of a payment goes towards an invoice it is already on. */
export function MatchAmountDialog({ books, invoice, paymentId, onClose, onSaved }: {
  books: InvoiceBooks;
  invoice: ApiInvoice;
  paymentId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const payment = invoice.payments.find(({ id }) => id === paymentId)!;
  const [typed, setTyped] = useState(payment.matched.toFixed(2));
  const target = invoice.credits_invoice_id ? "credit note" : "invoice";
  const preview = previewResize(invoice.id, paymentId, typedPence(typed), {
    invoices: books.invoices, startDate: books.vat.start_date,
  });
  const problem = amountProblem(typed, preview.matched.get(paymentId) ?? 0);
  const note = partsNote(
    payment, preview, { id: invoice.id, place: invoicePlace(invoice), name: invoice.project_name ?? invoice.client_name }, books.invoices,
  );

  const submit = () => {
    if (problem) return false;
    void save(
      () => send(`/api/invoices/${invoice.id}/payments/${paymentId}`, "PATCH", { amount: fromMinorUnits(typedPence(typed)) }),
      { title: "Amount changed", description: "The VAT page is up to date." },
    ).then((saved) => {
      if (!saved) return;
      onSaved();
      onClose();
    });
    return true;
  };

  return (
    <FormDialog
      title="Change the amount"
      description={`${invoiceName(invoice)} · the payment of ${money.plain(toMinorUnits(payment.amount))} on ${formatDate(payment.date)}`}
      submit="Save amount"
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField
        label={`How much of it is for this ${target} (£)`}
        type="money"
        large
        value={typed}
        onChange={setTyped}
        error={problem}
      />
      <InvoicePreviewBox
        owed={toMinorUnits(books.vat.owed)}
        preview={problem ? null : preview}
        project={null}
        nextProject={null}
        hints={problem ? [] : [
          ...(preview.spare > 0
            ? [{ text: `${money.plain(preview.spare)} of it will be on no invoice. If it was for another one, match it there next.` }]
            : []),
          ...(note ? [{ text: note }] : []),
        ]}
      />
    </FormDialog>
  );
}
