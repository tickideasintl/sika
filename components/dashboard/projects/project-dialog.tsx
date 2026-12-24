"use client";

import { useState } from "react";
import {
  FormDialog,
  send,
  TextField,
  useSave,
} from "@/components/dashboard/projects/form-dialog";
import { useVatOn } from "@/components/dashboard/projects/price-fields";
import { emptyProduct, ProductFields } from "@/components/dashboard/projects/product-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useApiQuery } from "@/hooks/use-api";
import { usePartyLabels } from "@/hooks/use-party-labels";
import { type DraftErrors, productBody } from "@/lib/project-drafts";
import type { ApiClient, ApiProject, ApiProjectSummary } from "@/types";

const NO_CLIENT = "__none__";
const PRICE_WORDS = { plus: "plus VAT", included: "including VAT", none: "no VAT", amount: "part VAT" };

function ClientSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const labels = usePartyLabels();
  const { data } = useApiQuery<{ clients: ApiClient[] }>("/api/clients");
  const clients = (data?.clients ?? []).filter((client) => client.is_active || client.id === value);
  return (
    <div className="space-y-1.5">
      <Label htmlFor="project-client">{labels.singular}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id="project-client"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_CLIENT}>No {labels.lowerSingular} yet</SelectItem>
          {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function NewProjectDialog({
  projects,
  onClose,
  onCreated,
}: {
  /** Newest first, to start a client's price the way their last one was quoted. */
  projects: ApiProjectSummary[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const vatOn = useVatOn();
  const { saving, failure, save } = useSave();
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState(NO_CLIENT);
  const [product, setProduct] = useState(emptyProduct);
  const [errors, setErrors] = useState<DraftErrors>({});
  const last = projects.find((project) => project.client_id === clientId && project.price_vat);

  const chooseClient = (id: string) => {
    setClientId(id);
    const quoted = projects.find((project) => project.client_id === id && project.price_vat)?.price_vat;
    setProduct((current) => ({
      ...current,
      price: {
        ...current.price,
        vatMode: quoted?.mode ?? "plus",
        vatRate: String((quoted?.rate_basis_points ?? 2000) / 100),
      },
    }));
  };

  const submit = () => {
    const checked = productBody(product, vatOn);
    const found: DraftErrors = { ...checked.errors };
    if (!name.trim()) found.name = "Enter a name.";
    else if (projects.some((project) => project.name.toLowerCase() === name.trim().toLowerCase())) {
      found.name = "You already have a project with this name.";
    }
    setErrors(found);
    if (!checked.body || found.name) return false;
    let id = "";
    void save(async () => {
      ({ id } = await send<{ id: string }>("/api/projects", "POST", {
        name: name.trim(),
        clientId: clientId === NO_CLIENT ? null : clientId,
        product: checked.body,
      }));
    }, { title: "Created", description: `${name.trim()} is ready for its other costs.` })
      .then((saved) => { if (saved) onCreated(id); });
    return true;
  };

  return (
    <FormDialog
      title="New project"
      description="You can add shipping, partners and other costs next."
      submit="Create project"
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField label="Project name" value={name} onChange={setName} error={errors.name} maxLength={120} autoFocus />
      <ClientSelect value={clientId} onChange={chooseClient} />
      <ProductFields
        draft={product}
        onChange={setProduct}
        errors={errors}
        priceHint={last?.price_vat
          ? `Starts as ${PRICE_WORDS[last.price_vat.mode]} because that is how you last priced for ${last.client_name}.`
          : undefined}
      />
    </FormDialog>
  );
}

export function EditProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project: ApiProject;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { saving, failure, save } = useSave();
  const [name, setName] = useState(project.name);
  const [clientId, setClientId] = useState(project.client_id ?? NO_CLIENT);
  const [notes, setNotes] = useState(project.notes ?? "");
  const [error, setError] = useState<string>();

  const submit = () => {
    setError(name.trim() ? undefined : "Enter a name.");
    if (!name.trim()) return false;
    void save(() => send(`/api/projects/${project.id}`, "PATCH", {
      name: name.trim(),
      clientId: clientId === NO_CLIENT ? null : clientId,
      notes: notes.trim() || null,
    }), { title: "Project saved" }).then((saved) => {
      if (!saved) return;
      onSaved();
      onClose();
    });
    return true;
  };

  return (
    <FormDialog
      title="Edit project"
      description={project.name}
      submit="Save changes"
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextField label="Project name" value={name} onChange={setName} error={error} maxLength={120} />
      <ClientSelect value={clientId} onChange={setClientId} />
      <div className="space-y-1.5">
        <Label htmlFor="project-notes">Notes (optional)</Label>
        <Textarea
          id="project-notes"
          rows={3}
          maxLength={2000}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
    </FormDialog>
  );
}
