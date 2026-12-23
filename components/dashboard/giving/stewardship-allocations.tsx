"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiFetch, useApiQuery } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { formatCalendarDate, localDateString } from "@/lib/civil-date";
import { TRANSACTION_CHANGED_EVENT } from "@/lib/client-events";
import type { getAllocationOverview } from "@/lib/db/stewardship-allocations";
import { CHRISTIAN_STEWARDSHIP_PRESET, fromMinorUnits, toMinorUnits, TOTAL_BASIS_POINTS } from "@/lib/stewardship-allocations";
import { formatCurrency } from "@/lib/utils";
import type { ApiGivingRecipient } from "@/types";

const endpoint = "/api/stewardship-allocations";
type Overview = Awaited<ReturnType<typeof getAllocationOverview>>;
type Reserve = Overview["reserves"][number];
type Preview = Overview["pending"][number];
type Version = Overview["versions"][number];
type DraftBucket = {
  key: string;
  name: string;
  percent: string;
  isTithe: boolean;
  isGivingReserve: boolean;
  linkedBudgetId?: string | null;
  linkedGoalId?: string | null;
  linkedGivingRecipientId?: string | null;
  linkedGivingDesignationId?: string | null;
};

function money(minor: number, currency: string) {
  return formatCurrency(fromMinorUnits(minor), currency);
}

function pct(basisPoints: number) {
  return `${basisPoints / 100}%`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1.5 text-sm font-medium"><span>{label}</span>{children}</label>;
}

const selectClass = "h-10 w-full rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function blankBucket(): DraftBucket {
  return { key: crypto.randomUUID?.() ?? `bucket-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: "", percent: "", isTithe: false, isGivingReserve: false };
}

async function post(url: string, body: object) {
  return apiFetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

function PlanEditor({ version, close, saved }: { version?: Version; close: () => void; saved: () => void }) {
  const [name, setName] = useState(version?.name ?? "");
  const [date, setDate] = useState(() => version && version.effectiveDate > localDateString() ? version.effectiveDate : localDateString());
  const [basis, setBasis] = useState(version?.incomeBasis ?? "net");
  const [categories, setCategories] = useState(version?.eligibleCategories.join(", ") ?? "");
  const [includeRefunds, setIncludeRefunds] = useState(version?.includeReimbursements ?? false);
  const [roundingKey, setRoundingKey] = useState(version?.roundingBucketKey ?? "");
  const [buckets, setBuckets] = useState<DraftBucket[]>(() => version?.buckets.map((bucket) => ({
    ...bucket, percent: String(bucket.basisPoints / 100),
  })) ?? [blankBucket()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const budgets = useApiQuery<{ budgets: { id: string; category: string }[] }>("/api/budgets").data?.budgets;
  const goals = useApiQuery<{ goals: { id: string; name: string }[] }>("/api/goals").data?.goals;
  const recipients = useApiQuery<{ recipients: ApiGivingRecipient[] }>("/api/giving-recipients").data?.recipients;
  const prepared = buckets.map(({ percent, ...bucket }) => ({
    ...bucket, basisPoints: Math.round((Number(percent) || 0) * 100),
  }));
  const total = prepared.reduce((sum, bucket) => sum + bucket.basisPoints, 0);

  function change(key: string, patch: Partial<DraftBucket>) {
    setBuckets((rows) => rows.map((row) => row.key === key ? { ...row, ...patch } : row));
  }

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (total > TOTAL_BASIS_POINTS || busy) return;
    setBusy(true);
    setError("");
    try {
      await post(endpoint, {
        name, effectiveDate: date, incomeBasis: basis, presetKey: version?.presetKey,
        eligibleCategories: categories.split(",").map((value) => value.trim()).filter(Boolean),
        includeReimbursements: includeRefunds, roundingBucketKey: roundingKey || null, buckets: prepared,
      });
      saved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not publish plan.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{version ? "Publish a new plan version" : "Configure allocation plan"}</DialogTitle>
          <DialogDescription>Income uses the plan in effect on its recorded date. Publishing never changes a recorded gift.</DialogDescription>
        </DialogHeader>
        <form className="min-h-0 space-y-4 overflow-y-auto px-5 pb-5 sm:px-6" onSubmit={publish}>
          <Field label="Plan name"><Input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Effective date"><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></Field>
            <Field label="Income basis">
              <select className={selectClass} value={basis} onChange={(event) => setBasis(event.target.value === "gross" ? "gross" : "net")}>
                <option value="net">Net deposit</option><option value="gross">Explicit gross income</option>
              </select>
            </Field>
          </div>
          {basis === "gross" && <p className="text-xs text-muted-foreground">Enter gross income on each income transaction; without it, no reserve is funded.</p>}
          <Field label="Eligible income categories (optional)">
            <Input placeholder="All eligible categories, or e.g. Salary, Freelance" value={categories} onChange={(event) => setCategories(event.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={includeRefunds} onChange={(event) => setIncludeRefunds(event.target.checked)} />
            Include reimbursements and refunds
          </label>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Allocation buckets</h3>
            {buckets.map((bucket, index) => {
              const funds = recipients?.find((recipient) => recipient.id === bucket.linkedGivingRecipientId)?.designations;
              return (
                <fieldset key={bucket.key} className="space-y-2 rounded-lg border border-border/70 p-3">
                  <legend className="px-1 text-xs text-muted-foreground">Bucket {index + 1}</legend>
                  <div className="grid grid-cols-[1fr_5rem] gap-2">
                    <Field label="Name"><Input value={bucket.name} onChange={(event) => change(bucket.key, { name: event.target.value })} maxLength={100} required /></Field>
                    <Field label="Percent"><Input type="number" min="0.01" max="100" step="0.01" value={bucket.percent} onChange={(event) => change(bucket.key, { percent: event.target.value })} required /></Field>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-40 flex-1"><Field label="Purpose">
                      <select className={selectClass} value={bucket.isTithe ? "tithe" : bucket.isGivingReserve ? "giving" : "allocation"}
                        onChange={(event) => change(bucket.key, {
                          isTithe: event.target.value === "tithe", isGivingReserve: event.target.value !== "allocation",
                        })}>
                        <option value="allocation">Allocation only</option><option value="giving">Giving reserve</option><option value="tithe">Tithe reserve</option>
                      </select>
                    </Field></div>
                    <Button type="button" variant="ghost" disabled={buckets.length === 1} onClick={() => {
                      if (roundingKey === bucket.key) setRoundingKey("");
                      setBuckets((rows) => rows.filter((row) => row.key !== bucket.key));
                    }}>Remove</Button>
                  </div>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">Optional links</summary>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <Field label="Budget"><select className={selectClass} value={bucket.linkedBudgetId ?? ""} onChange={(event) => change(bucket.key, { linkedBudgetId: event.target.value || null })}>
                        <option value="">None</option>{budgets?.map((budget) => <option key={budget.id} value={budget.id}>{budget.category}</option>)}
                      </select></Field>
                      <Field label="Goal"><select className={selectClass} value={bucket.linkedGoalId ?? ""} onChange={(event) => change(bucket.key, { linkedGoalId: event.target.value || null })}>
                        <option value="">None</option>{goals?.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}
                      </select></Field>
                      <Field label="Giving recipient"><select className={selectClass} value={bucket.linkedGivingRecipientId ?? ""} onChange={(event) => change(bucket.key, { linkedGivingRecipientId: event.target.value || null, linkedGivingDesignationId: null })}>
                        <option value="">None</option>{recipients?.map((recipient) => <option key={recipient.id} value={recipient.id}>{recipient.name}</option>)}
                      </select></Field>
                      {funds && <Field label="Giving fund"><select className={selectClass} value={bucket.linkedGivingDesignationId ?? ""} onChange={(event) => change(bucket.key, { linkedGivingDesignationId: event.target.value || null })}>
                        <option value="">None</option>{funds.map((fund) => <option key={fund.id} value={fund.id}>{fund.name}</option>)}
                      </select></Field>}
                    </div>
                  </details>
                </fieldset>
              );
            })}
            <Button type="button" variant="outline" disabled={buckets.length >= 30} onClick={() => setBuckets((rows) => [...rows, blankBucket()])}>Add bucket</Button>
          </div>
          <Field label="Rounding remainder">
            <select className={selectClass} value={roundingKey} onChange={(event) => setRoundingKey(event.target.value)}>
              <option value="">Last bucket</option>
              {buckets.map((bucket, index) => <option key={bucket.key} value={bucket.key}>{bucket.name || `Bucket ${index + 1}`}</option>)}
            </select>
          </Field>
          <p className="text-sm" aria-live="polite">
            {total <= TOTAL_BASIS_POINTS
              ? `${pct(total)} allocated · ${pct(TOTAL_BASIS_POINTS - total)} unallocated`
              : <span className="text-destructive">{pct(total)} allocated. Bucket percentages must total at most 100%.</span>}
          </p>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter><Button type="submit" disabled={busy || total > TOTAL_BASIS_POINTS}>{busy ? "Publishing…" : "Publish plan"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RecordGift({ reserve, gifts, close, saved }: { reserve: Reserve; gifts: Overview["gifts"]; close: () => void; saved: () => void }) {
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(localDateString);
  const [giftId, setGiftId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { bucket, currency, remainingReserveMinor } = reserve;
  const accounts = useApiQuery<{ accounts: { id: string; name: string; is_active: boolean }[] }>("/api/financial-accounts").data?.accounts;
  const matching = gifts.filter((gift) =>
    (!bucket.linkedGivingRecipientId || gift.givingRecipientId === bucket.linkedGivingRecipientId) &&
    (!bucket.linkedGivingDesignationId || gift.givingDesignationId === bucket.linkedGivingDesignationId),
  );
  async function record(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await post(`${endpoint}/fulfill`, {
        bucketId: bucket.id, amountMinor: amount ? toMinorUnits(Number(amount)) : undefined,
        ...(giftId ? { transactionId: giftId } : { date, accountId: accountId || null }),
      });
      saved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not record gift.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record gift from {bucket.name}</DialogTitle>
          <DialogDescription>{money(remainingReserveMinor, currency)} still reserved. Link an existing gift to avoid recording it twice.</DialogDescription>
        </DialogHeader>
        <form onSubmit={record} className="space-y-4 overflow-y-auto px-5 pb-5 sm:px-6">
          <Field label="Gift"><select className={selectClass} value={giftId} onChange={(event) => setGiftId(event.target.value)}>
            <option value="">Record a new gift</option>
            {matching.map((gift) => <option key={gift.id} value={gift.id}>{gift.payee || gift.category} · {formatCalendarDate(gift.date)} · {formatCurrency(Number(gift.amount), currency)}</option>)}
          </select></Field>
          <Field label={giftId ? "Amount to link (optional)" : "Gift amount"}>
            <Input type="number" inputMode="decimal" min="0.01" max={fromMinorUnits(remainingReserveMinor)} step="0.01" required={!giftId}
              value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
          {!giftId && <>
            <Field label="Date given"><Input type="date" value={date} max={localDateString()} onChange={(event) => setDate(event.target.value)} required /></Field>
            <Field label="Account (optional)"><select className={selectClass} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">No account</option>
              {accounts?.filter((account) => account.is_active).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select></Field>
          </>}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter><Button type="submit" disabled={busy}>{busy ? "Saving…" : giftId ? "Link gift" : "Record gift"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PreviewList({ title, items, currency }: { title: string; items: Preview[]; currency: string }) {
  if (!items.length) return null;
  return (
    <details className="rounded-lg border border-border/70 p-3">
      <summary className="cursor-pointer text-sm font-medium">{title} · Preview only</summary>
      <ul className="mt-2 space-y-2 text-sm">
        {items.map(({ id, date, name, preview }) => (
          <li key={id}>
            <p>{name} <span className="text-xs text-muted-foreground">· {formatCalendarDate(date)}</span></p>
            <p className="text-xs text-muted-foreground">
              {preview.incomeMinor === null ? "Gross income is required for this plan." :
                [...preview.buckets.map((bucket) => `${bucket.name} ${money(bucket.amountMinor, currency)}`),
                  ...(preview.unallocatedMinor ? [`Unallocated ${money(preview.unallocatedMinor, currency)}`] : [])].join(" · ")}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function StewardshipAllocations() {
  const { data, error, loading, refresh } = useApiQuery<Overview & { canEdit: boolean; recurringPreviews: Preview[] }>(endpoint);
  const { toast } = useToast();
  const [editor, setEditor] = useState(false);
  const [reserve, setReserve] = useState<Reserve | null>(null);
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    window.addEventListener(TRANSACTION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TRANSACTION_CHANGED_EVENT, refresh);
  }, [refresh]);
  useEffect(() => {
    function closeDialogs() {
      setEditor(false);
      setReserve(null);
    }
    window.addEventListener("workspace-changed", closeDialogs);
    return () => window.removeEventListener("workspace-changed", closeDialogs);
  }, []);

  async function applyPreset() {
    setApplying(true);
    try {
      await post(endpoint, { applyPreset: true, effectiveDate: localDateString() });
      refresh();
      toast({ title: "Christian stewardship enabled" });
    } catch (failure) {
      toast({ title: "Could not enable stewardship", description: failure instanceof Error ? failure.message : undefined, variant: "destructive" });
    } finally {
      setApplying(false);
    }
  }

  const plan = data?.activePlan;
  const total = plan?.buckets.reduce((sum, bucket) => sum + bucket.basisPoints, 0) ?? 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Stewardship allocations</CardTitle>
        <CardDescription>Set aside part of cleared income automatically. A reserve is not a gift until you record or link one.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {loading && !data && <p className="text-sm text-muted-foreground">Loading stewardship…</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error} <Button variant="link" onClick={refresh}>Try again</Button></p>}
        {data && <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">{plan?.name ?? "No active allocation plan"}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {plan ? `Effective ${formatCalendarDate(plan.effectiveDate)} · ${plan.incomeBasis === "gross" ? "Gross income" : "Net deposit"} · ${pct(TOTAL_BASIS_POINTS - total)} unallocated`
                  : `The optional Christian stewardship preset suggests ${pct(CHRISTIAN_STEWARDSHIP_PRESET.buckets[0].basisPoints)} tithe. You can change every bucket and rate.`}
              </p>
              {plan && <ul className="mt-2 flex flex-wrap gap-1.5">{plan.buckets.map((bucket) => (
                <li key={bucket.id} className="rounded-full bg-secondary px-2.5 py-1 text-xs">{bucket.name} {pct(bucket.basisPoints)}</li>
              ))}</ul>}
            </div>
            {data.canEdit && <div className="flex flex-wrap gap-2">
              {!data.versions.length && <Button onClick={applyPreset} disabled={applying || loading}>{applying ? "Enabling…" : "Use Christian stewardship preset"}</Button>}
              <Button variant="outline" disabled={loading || applying} onClick={() => setEditor(true)}>{plan || data.versions.length ? "Configure plan" : "Create custom plan"}</Button>
            </div>}
          </div>
          {data.versions.length > 1 || (!plan && data.versions.length > 0) ? <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Plan versions</summary>
            <ul className="mt-1 space-y-1">{data.versions.map((version) => (
              <li key={version.id} className="text-xs">{version.name} · {formatCalendarDate(version.effectiveDate)}{version.id === plan?.id ? " · Current" : ""}</li>
            ))}</ul>
          </details> : null}
          {data.versions.length > 0 && <div className="space-y-2">
            <h3 className="text-sm font-semibold">Giving reserves</h3>
            {data.reserves.length === 0 && <p className="text-sm text-muted-foreground">No reserves funded yet. Eligible cleared income will appear here.</p>}
            {data.reserves.map((item) => (
              <div key={`${item.bucket.id}:${item.currency}`} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
                <div className="space-y-1"><p className="text-sm font-medium">{item.bucket.name}</p>
                  <p className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">Reserved {money(item.remainingReserveMinor, item.currency)}</span>
                    {" · "}Recorded giving {money(item.fulfilledMinor, item.currency)}
                  </p>
                </div>
                {data.canEdit && item.remainingReserveMinor > 0 && item.currency === data.currency && (
                  <Button size="sm" variant="outline" disabled={loading} onClick={() => setReserve(item)}>Record gift</Button>
                )}
              </div>
            ))}
          </div>}
          {data.recent.length > 0 && <div className="space-y-2">
            <h3 className="text-sm font-semibold">Recent income allocations</h3>
            {data.recent.map((item) => {
              const balances = new Map<string, { name: string; amount: number }>();
              for (const { bucket, entry } of item.entries) {
                balances.set(entry.bucketId, { name: bucket, amount: (balances.get(entry.bucketId)?.amount ?? 0) + entry.amountMinor });
              }
              const adjusted = item.entries.filter(({ entry }) => entry.entryType === "adjustment");
              return <div className="space-y-1 rounded-lg border border-border/70 p-3 text-sm" key={item.id}>
                <p className="font-medium">{item.name} {item.depositMinor !== null && `· ${money(item.depositMinor, item.currency)}`}</p>
                <p className="text-xs text-muted-foreground">
                  {item.date && formatCalendarDate(item.date)}
                  {item.incomeMinor !== null && item.incomeMinor !== item.depositMinor && ` · ${money(item.incomeMinor, item.currency)} allocation basis`}
                </p>
                <p className="text-xs">{[...balances.values()].filter(({ amount }) => amount > 0).map(({ name, amount }) =>
                  `${name} ${money(amount, item.currency)}`).concat(item.unallocatedMinor ? [`Unallocated ${money(item.unallocatedMinor, item.currency)}`] : []).join(" · ") || "No current allocation"}</p>
                {adjusted.length > 0 && <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">Adjustment history</summary>
                  <ul className="mt-1">{adjusted.map(({ bucket, entry }) => <li key={entry.id}>{bucket} · {money(entry.amountMinor, item.currency)} · {entry.note}</li>)}</ul>
                </details>}
              </div>;
            })}
          </div>}
          {data.missingGross.length > 0 && <p className="text-sm text-muted-foreground">No reserve was funded for income missing an explicit gross amount: {data.missingGross.map((row) => row.name).join(", ")}.</p>}
          <PreviewList title="Pending income" items={data.pending} currency={data.currency} />
          <PreviewList title="Recurring income" items={data.recurringPreviews} currency={data.currency} />
          {editor && data.canEdit && <PlanEditor version={plan ?? data.versions[0]} close={() => setEditor(false)} saved={() => {
            setEditor(false); refresh(); toast({ title: "Stewardship plan published" });
          }} />}
          {reserve && data.canEdit && <RecordGift reserve={reserve} gifts={data.gifts} close={() => setReserve(null)} saved={() => {
            setReserve(null); window.dispatchEvent(new Event(TRANSACTION_CHANGED_EVENT)); toast({ title: "Gift recorded against reserve" });
          }} />}
        </>}
      </CardContent>
    </Card>
  );
}
