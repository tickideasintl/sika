"use client";

import { useState } from "react";
import { toMinorUnits } from "@sika/core/money";
import { InvoicePreviewBox, useInvoicePayments } from "@/components/dashboard/invoices/invoice-form";
import { PaymentPicker } from "@/components/dashboard/invoices/payment-picker";
import { FieldError, FormDialog, send, TextField, useSave } from "@/components/dashboard/projects/form-dialog";
import { useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { invoiceFigures, invoiceName, previewInvoice, projectWithPayments, vatInvoice } from "@/lib/invoices";
import { projectMoney } from "@/lib/project-text";
import type { ApiInvoice, ApiInvoicePayment, ApiProject } from "@/types";

const money = projectMoney("GBP");

/** Puts payments already in Sika on an invoice. */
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
  const [error, setError] = useState<string>();
  const place = {
    direction: invoice.direction, projectId: invoice.project_id, costId: invoice.cost_id, party: invoice.party,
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
    (paymentId ? payment.id === paymentId : invoice.project_id !== null && payment.project_id === invoice.project_id);
  const own = offered.data?.payments ?? [];
  // A payment ticked in one search stays in the list during the next.
  const payments = [...new Map([
    ...[...own, ...chosen].filter((payment) => !wanted || isPicked(payment)),
    ...(wanted ? found.data?.payments ?? [] : []),
  ].filter((payment) => !invoice.payments.some(({ id }) => id === payment.id)).map((row) => [row.id, row] as const)).values()];
  const picked = payments.filter(isPicked);
  const preview = picked.length > 0
    ? previewInvoice(vatInvoice(invoice), picked.map(({ id }) => id), {
        invoices: books.invoices, payments, startDate: books.vat.start_date,
      })
    : null;

  const submit = () => {
    if (picked.length === 0) {
      setError("Choose a payment.");
      return false;
    }
    void save(
      () => send(`/api/invoices/${invoice.id}/payments`, "POST", { paymentIds: picked.map(({ id }) => id) }),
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
  const listError = offered.error ?? found.error;
  const hints = preview
    ? [
        {
          text: `${money.plain(preview.left)} will be left on the invoice.${
            preview.owed === 0 ? " The invoice already counts this VAT." : ""}`,
        },
        ...(preview.spare > 0
          ? [{ text: `${money.plain(preview.spare)} of what you ticked is more than the invoice, so it stays on no invoice.` }]
          : []),
      ]
    : [];
  return (
    <FormDialog
      title="Match a payment"
      description={`${invoiceName(invoice)} · ${invoice.party} · ${money.plain(left)} left`}
      submit={picked.length > 1 ? "Match payments" : "Match payment"}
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
          label={sent ? "Money received with no invoice" : "Payments with no invoice"}
          payments={payments}
          invoices={books.invoices}
          projectId={invoice.project_id}
          isPicked={isPicked}
          onToggle={(payment) => {
            setError(undefined);
            setPicks((current) => ({ ...current, [payment.id]: !isPicked(payment) }));
            setChosen((current) => [...current.filter(({ id }) => id !== payment.id), payment]);
          }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {listError ?? (offered.loading || found.loading && wanted
            ? "Loading…"
            : wanted
              ? "No payments match."
              : `Nothing to match yet. ${
                  invoice.project_id
                    ? `Use ${sent ? "Money in" : "Add cost"} on the project when it is paid.`
                    : "Add it in Transactions when it is paid, or search for it above."}`)}
        </p>
      )}
      <FieldError>{error}</FieldError>
      <InvoicePreviewBox
        owed={toMinorUnits(books.vat.owed)}
        preview={preview}
        project={project}
        nextProject={preview && project && projectWithPayments(project, preview, picked, invoice.cost_id)}
        hints={hints}
      />
    </FormDialog>
  );
}
