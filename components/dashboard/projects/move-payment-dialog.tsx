"use client";

import { useState } from "react";
import { FieldError, FormDialog, send, useSave } from "@/components/dashboard/projects/form-dialog";
import type { InvoiceRef } from "@/lib/invoices";
import { invoiceList } from "@/lib/invoices";
import { useProjectMoney } from "@/components/dashboard/projects/price-fields";
import { ProjectPlaceFields } from "@/components/dashboard/projects/project-place-fields";
import { Button } from "@/components/ui/button";
import { formatCalendarDate } from "@/lib/civil-date";
import { placeFields, savedPlace } from "@/lib/project-place";
import type { ApiProject, ApiProjectPayment } from "@/types";

/** Moves a payment to another cost or project, or takes it off. The transaction itself stays. */
export function MovePaymentDialog({
  project,
  payment,
  invoices,
  onClose,
  onSaved,
}: {
  project: ApiProject;
  payment: ApiProjectPayment;
  /** The project's invoices that hold it here. That part moves only with them. */
  invoices: readonly InvoiceRef[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const money = useProjectMoney();
  const { saving, failure, save } = useSave();
  const [place, setPlace] = useState(() => savedPlace({ project_id: project.id, project_cost_id: payment.cost_id }));
  const [error, setError] = useState<string>();
  const held = Math.round((payment.amount - payment.own_amount) * 100);
  const isHeld = payment.own_amount === 0;
  const holder = invoices.length > 0 ? invoiceList(invoices) : "an invoice";

  const finish = async (body: object, title: string) => {
    if (await save(() => send(`/api/transactions/${payment.id}`, "PATCH", body), { title })) {
      onSaved();
      onClose();
    }
  };
  const submit = () => {
    if (isHeld) {
      onClose();
      return true;
    }
    const fields = placeFields(place, payment.type);
    if ("error" in fields) {
      setError(`${fields.error}.`);
      return false;
    }
    void finish(fields, "Payment moved");
    return true;
  };

  return (
    <FormDialog
      title="Move this payment"
      description={`${payment.payee || payment.category}, ${money.plain(Math.round(payment.amount * 100))} on ${formatCalendarDate(payment.date)}`}
      submit={isHeld ? "Close" : "Move payment"}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
      extraAction={isHeld ? undefined :
        <Button
          type="button"
          variant="ghost"
          className="h-11 w-full"
          disabled={saving}
          onClick={() => void finish({ projectId: null }, "Taken off the project")}
        >
          Take off the project
        </Button>
      }
    >
      {held > 0 && (
        <p className="rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px] tabular-nums">
          {isHeld ? "This" : money.plain(held)} is here because it is on {holder}. To move it, change what the invoice is for
          or take the payment off it, on the VAT page.
          {!isHeld && ` The other ${money.plain(Math.round(payment.own_amount * 100))} can move by itself.`}
        </p>
      )}
      {!isHeld && (
        <>
          <ProjectPlaceFields
            place={place}
            type={payment.type === "income" ? "income" : "expense"}
            onChange={(next) => { setPlace(next); setError(undefined); }}
            optional={false}
          />
          <FieldError>{error}</FieldError>
          <p className="text-xs text-muted-foreground">The payment stays in Transactions either way, so Reports does not change.</p>
        </>
      )}
    </FormDialog>
  );
}
