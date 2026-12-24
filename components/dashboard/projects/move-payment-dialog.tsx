"use client";

import { useState } from "react";
import { FieldError, FormDialog, send, useSave } from "@/components/dashboard/projects/form-dialog";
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
  onClose,
  onSaved,
}: {
  project: ApiProject;
  payment: ApiProjectPayment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const money = useProjectMoney();
  const { saving, failure, save } = useSave();
  const [place, setPlace] = useState(() => savedPlace({ project_id: project.id, project_cost_id: payment.cost_id }));
  const [error, setError] = useState<string>();

  const finish = async (body: object, title: string) => {
    if (await save(() => send(`/api/transactions/${payment.id}`, "PATCH", body), { title })) {
      onSaved();
      onClose();
    }
  };
  const submit = () => {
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
      submit="Move payment"
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
      extraAction={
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
      <ProjectPlaceFields
        place={place}
        type={payment.type === "income" ? "income" : "expense"}
        onChange={(next) => { setPlace(next); setError(undefined); }}
        optional={false}
      />
      <FieldError>{error}</FieldError>
      <p className="text-xs text-muted-foreground">The payment stays in Transactions either way, so Reports does not change.</p>
    </FormDialog>
  );
}
