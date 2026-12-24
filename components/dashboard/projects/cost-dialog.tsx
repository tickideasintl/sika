"use client";

import { useState } from "react";
import { ChoiceChips } from "@/components/dashboard/choice-chips";
import {
  FormDialog,
  Preview,
  PreviewLine,
  send,
  TextField,
  useSave,
} from "@/components/dashboard/projects/form-dialog";
import {
  PriceFields,
  SupplierPriceFields,
  useProjectMoney,
  useVatOn,
} from "@/components/dashboard/projects/price-fields";
import { Button } from "@/components/ui/button";
import {
  type CostBody,
  type CostDraft,
  costBody,
  type DraftErrors,
  draftCost,
  savedCost,
} from "@/lib/project-drafts";
import { PROJECT_COST_GROUPS, projectProfit } from "@/lib/project-profit";
import type { ApiProject, ApiProjectCost, ProjectCostGroup } from "@/types";

export function GroupChoice({ value, onChange }: { value: ProjectCostGroup; onChange: (group: ProjectCostGroup) => void }) {
  return (
    <ChoiceChips
      label="Type of cost"
      options={PROJECT_COST_GROUPS.map(({ id, label }) => ({ value: id, label }))}
      value={value}
      onChange={onChange}
    />
  );
}

export const otherShares = (project: ApiProject, costId?: string) =>
  project.costs.reduce((sum, cost) => sum + (cost.id === costId ? 0 : cost.share_basis_points), 0);

/** A cost in the plan: a partner's terms, or an amount in either currency. */
export function PlannedCostFields({
  draft,
  onChange,
  errors,
}: {
  draft: CostDraft;
  onChange: (draft: CostDraft) => void;
  errors: DraftErrors;
}) {
  const vatOn = useVatOn();
  const partner = draft.group === "partners";
  const price = {
    draft: draft.price,
    onChange: (next: CostDraft["price"]) => onChange({ ...draft, price: next }),
    errors,
    field: "amount",
    figures: ["You pay", "Costs the project", "You reclaim"] as [string, string, string],
  };
  return (
    <>
      <TextField
        label={partner ? "Their name" : "Name this cost"}
        value={draft.name}
        onChange={(name) => onChange({ ...draft, name })}
        error={errors.name}
        maxLength={120}
      />
      {partner ? (
        <>
          <TextField
            label="Share of the profit (%)"
            type="money"
            placeholder="0"
            value={draft.share}
            onChange={(share) => onChange({ ...draft, share })}
            error={errors.share}
            hint="Use a share, a fixed amount or both. A share is taken from the profit after every other cost."
          />
          <PriceFields
            {...price}
            label="Fixed amount"
            question="Do they charge you VAT?"
            hint={vatOn && draft.price.vatMode !== "none"
              ? "Their share is worked out before VAT, and their VAT goes on top."
              : undefined}
          />
        </>
      ) : (
        <SupplierPriceFields
          {...price}
          currencyLabel="It will be charged in"
          amountLabel="Amount"
          question="That amount is"
          partVat={draft.group === "shipping" || draft.price.vatMode === "amount"
            ? "Part VAT, such as duty and import VAT"
            : undefined}
          large
        />
      )}
    </>
  );
}

/** Shows what a change does to the project before it is saved. */
export function ProfitPreview({
  project,
  next,
  owed = "you",
}: {
  project: ApiProject;
  next: ApiProject | null;
  /** Whose unpaid amount the change affects. */
  owed?: "you" | "client";
}) {
  const money = useProjectMoney();
  const vatOn = useVatOn();
  const before = projectProfit(project);
  if (!next) {
    return (
      <Preview>
        <span className="text-muted-foreground tabular-nums">
          {before.priced
            ? `Expected profit is ${money.plain(before.expectedProfit)} now.`
            : "Expected profit is not known until there is a price."}
        </span>
      </Preview>
    );
  }
  const after = projectProfit(next);
  const change = (from: number, to: number) => `${money.plain(from)} → ${money.plain(to)}`;
  return (
    <Preview>
      {after.priced
        ? <PreviewLine label="Expected profit" value={change(before.expectedProfit, after.expectedProfit)} />
        : <PreviewLine label="Expected cost" value={change(before.cost.expected, after.cost.expected)} />}
      {owed === "client"
        ? after.priced && <PreviewLine label="Client still to pay" value={change(before.due.gross, after.due.gross)} />
        : <PreviewLine label="You still have to pay" value={change(before.cost.left.gross, after.cost.left.gross)} />}
      {vatOn && (
        <p className="pt-2 text-xs text-muted-foreground">
          Profit leaves VAT out. What is still to pay includes it.
        </p>
      )}
    </Preview>
  );
}

export const withCost = (project: ApiProject, body: CostBody): ApiProject =>
  ({ ...project, costs: [...project.costs, draftCost(body)] });

export function EditCostDialog({
  project,
  cost,
  onClose,
  onSaved,
}: {
  project: ApiProject;
  cost: ApiProjectCost;
  onClose: () => void;
  onSaved: () => void;
}) {
  const vatOn = useVatOn();
  const { saving, failure, save } = useSave();
  const [draft, setDraft] = useState(() => savedCost(cost));
  const [errors, setErrors] = useState<DraftErrors>({});
  const url = `/api/projects/${project.id}/costs/${cost.id}`;
  const check = () => costBody(draft, { vatOn, otherShares: otherShares(project, cost.id), unplanned: true });
  const { body } = check();

  const finish = async (work: () => Promise<unknown>, title: string) => {
    if (await save(work, { title })) {
      onSaved();
      onClose();
    }
  };
  const submit = () => {
    const checked = check();
    setErrors(checked.errors ?? {});
    if (!checked.body) return false;
    void finish(() => send(url, "PATCH", checked.body), "Cost saved");
    return true;
  };

  return (
    <FormDialog
      title="Change this cost"
      description={project.name}
      submit="Save changes"
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
      extraAction={
        <Button
          type="button"
          variant="ghost"
          className="h-11 w-full text-destructive"
          disabled={saving}
          onClick={() => void finish(() => send(url, "DELETE"), "Cost removed")}
        >
          Remove
        </Button>
      }
    >
      <GroupChoice value={draft.group} onChange={(group) => setDraft({ ...draft, group })} />
      <PlannedCostFields draft={draft} onChange={setDraft} errors={errors} />
      <ProfitPreview
        project={project}
        next={body
          ? {
              ...project,
              costs: project.costs.map((item) =>
                item.id === cost.id ? draftCost(body, { id: cost.id, is_final: cost.is_final }) : item),
            }
          : null}
      />
    </FormDialog>
  );
}
