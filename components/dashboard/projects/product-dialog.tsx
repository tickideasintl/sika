"use client";

import { useState } from "react";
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
import { formatOriginalAmount } from "@/lib/foreign-payment";
import {
  type DraftErrors,
  draftProduct,
  emptyPrice,
  type ProductDraft,
  productBody,
  savedPrice,
} from "@/lib/project-drafts";
import { projectProfit } from "@/lib/project-profit";
import type { ApiProject, ApiProjectProduct } from "@/types";

export const emptyProduct = (): ProductDraft => (
  { name: "", quantity: "", price: emptyPrice("plus"), supplier: emptyPrice("plus") }
);

export function ProductFields({
  draft,
  onChange,
  errors,
  priceHint,
}: {
  draft: ProductDraft;
  onChange: (draft: ProductDraft) => void;
  errors: DraftErrors;
  priceHint?: string;
}) {
  const vatOn = useVatOn();
  const money = useProjectMoney();
  const { body } = productBody(draft, vatOn);
  const priced = body && body.unitPrice !== null ? body : null;
  const figures = priced && projectProfit({ status: "active", payments: [], ...draftProduct(priced) });
  const supplier = priced?.supplier;
  return (
    <>
      <div className="grid grid-cols-2 items-start gap-3">
        <TextField
          label="What you are selling"
          value={draft.name}
          onChange={(name) => onChange({ ...draft, name })}
          error={errors.product}
          maxLength={120}
        />
        <TextField
          label="Quantity"
          type="whole"
          value={draft.quantity}
          onChange={(quantity) => onChange({ ...draft, quantity })}
          error={errors.quantity}
        />
      </div>
      <SupplierPriceFields
        currencyLabel="The supplier charges in"
        amountLabel="Supplier price per unit"
        foreignHint={vatOn
          ? "An overseas supplier does not charge UK VAT. Add any import VAT later, together with the duty."
          : undefined}
        question="That supplier price is"
        figures={["You pay", "Costs you", "You reclaim"]}
        draft={draft.supplier}
        onChange={(next) => onChange({ ...draft, supplier: next })}
        errors={errors}
        field="supplier"
      />
      <PriceFields
        label="Your price per unit"
        question="Your price is"
        figures={["Client pays", "You keep", "VAT for HMRC"]}
        draft={draft.price}
        onChange={(next) => onChange({ ...draft, price: next })}
        errors={errors}
        field="price"
        hint={vatOn ? priceHint : undefined}
      />
      <Preview>
        {figures && priced ? (
          <>
            <PreviewLine label={vatOn ? "Sale, before VAT" : "Sale"} value={money.plain(figures.agreed.net)} />
            <PreviewLine
              label={supplier?.currency
                ? `Supplier cost (${formatOriginalAmount(priced.quantity * supplier.unitPrice, supplier.currency)})`
                : "Supplier cost"}
              value={money.plain(-figures.cost.plan.net)}
            />
            <PreviewLine total label="Before any other costs" value={money.plain(figures.plannedProfit)} />
            {figures.agreed.vat > 0 && (
              <p className="pt-2 text-xs text-muted-foreground tabular-nums">
                The client pays {money.plain(figures.agreed.gross)} in all, with VAT.
              </p>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">
            Fill in the quantity and your price to see the difference. You can leave the price until it is agreed.
          </span>
        )}
      </Preview>
    </>
  );
}

/** Adds something to sell, or changes it together with its supplier price. */
export function ProductDialog({
  project,
  product,
  onClose,
  onSaved,
}: {
  project: ApiProject;
  product: ApiProjectProduct | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const vatOn = useVatOn();
  const { saving, failure, save } = useSave();
  const [errors, setErrors] = useState<DraftErrors>({});
  const [draft, setDraft] = useState<ProductDraft>(() => {
    if (!product) return emptyProduct();
    const supplier = project.costs.find((cost) => cost.product_id === product.id);
    return {
      name: product.name,
      quantity: String(product.quantity),
      price: savedPrice(product, product.unit_price),
      supplier: supplier ? savedPrice(supplier, supplier.planned_amount) : emptyPrice("plus"),
    };
  });
  const url = `/api/projects/${project.id}/products${product ? `/${product.id}` : ""}`;

  const finish = async (work: () => Promise<unknown>, title: string) => {
    if (await save(work, { title })) {
      onSaved();
      onClose();
    }
  };
  const submit = () => {
    const checked = productBody(draft, vatOn);
    setErrors(checked.errors ?? {});
    if (!checked.body) return false;
    void finish(() => send(url, product ? "PATCH" : "POST", checked.body), "Saved");
    return true;
  };

  return (
    <FormDialog
      title={product ? "Change what you are selling" : "Add something to sell"}
      description={project.name}
      submit={product ? "Save changes" : "Add to project"}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
      extraAction={product && (
        <Button
          type="button"
          variant="ghost"
          className="h-11 w-full text-destructive"
          disabled={saving}
          onClick={() => void finish(() => send(url, "DELETE"), "Removed")}
        >
          Remove
        </Button>
      )}
    >
      <ProductFields draft={draft} onChange={setDraft} errors={errors} />
    </FormDialog>
  );
}
