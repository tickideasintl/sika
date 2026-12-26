"use client";

import { useState } from "react";
import { exchangeRate, homeAmountFromRate } from "@sika/core/foreign-payment";
import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { GroupChoice, otherShares, PlannedCostFields, ProfitPreview, withCost } from "@/components/dashboard/projects/cost-dialog";
import { FieldError, FormDialog, send, TextField, useSave } from "@/components/dashboard/projects/form-dialog";
import { CurrencyChoice, useProjectMoney, useVatOn } from "@/components/dashboard/projects/price-fields";
import { Segmented } from "@/components/dashboard/vat/segmented";
import { VatFields } from "@/components/dashboard/vat/vat-fields";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApiQuery } from "@/hooks/use-api";
import { useDebounce } from "@/hooks/use-debounce";
import type { InvoiceBooks } from "@/hooks/use-invoices";
import { formatCalendarDate, localDateString } from "@/lib/civil-date";
import { currencySymbol, formatOriginalAmount } from "@/lib/foreign-payment";
import { amountProblem, invoiceList, previewSplit, typedPence, unpaidInvoices } from "@/lib/invoices";
import { type CostDraft, costBody, type DraftErrors, draftCost, emptyCost, plannedPaymentVat } from "@/lib/project-drafts";
import { NEW_COST } from "@/lib/project-place";
import { projectProfit } from "@/lib/project-profit";
import { currencyWord, rateText } from "@/lib/project-text";
import { cn, formatCurrency } from "@/lib/utils";
import { draftVat, savedVatDraft, type VatDraft } from "@/lib/vat";
import type {
  ApiAttachablePayment,
  ApiFinancialAccount,
  ApiProject,
  ApiProjectDefaults,
  ApiProjectPayment,
  Category,
  ProjectCostGroup,
} from "@/types";

const NO_ACCOUNT = "__unassigned__";
const NO_INVOICE = "__none__";
/** Follows the oldest unpaid invoice until someone chooses. */
const LIKELIEST = [{ id: "", amount: null }];

type Tab = "paid" | "have" | "later";

/** Fields left null follow the project until someone changes them. */
interface PaymentDraft {
  tab: Tab;
  group: ProjectCostGroup;
  costId: string;
  newName: string;
  currency: string | null;
  amount: string;
  /** What left the account, when the amount is in another currency. */
  home: string | null;
  fee: string;
  date: string;
  accountId: string | null;
  category: string | null;
  payee: string | null;
  vat: VatDraft | null;
  picked: ApiAttachablePayment | null;
  /** The invoices it is for, with how much of it is for each once someone has changed that. */
  invoices: { id: string; amount: string | null }[];
  later: CostDraft;
}

export function PaymentDialog({
  project,
  defaults,
  kind,
  books,
  onClose,
  onSaved,
}: {
  project: ApiProject;
  defaults: ApiProjectDefaults;
  kind: "cost" | "income";
  /** The workspace's invoices, while VAT counts by them. */
  books?: InvoiceBooks;
  onClose: () => void;
  onSaved: (group: ProjectCostGroup | null) => void;
}) {
  const income = kind === "income";
  const type = income ? "income" : "expense";
  const vatOn = useVatOn();
  const money = useProjectMoney();
  const { saving, failure, save } = useSave();
  const { data: accountData } = useApiQuery<{ accounts: ApiFinancialAccount[] }>("/api/financial-accounts");
  const { data: categoryData } = useApiQuery<{ categories: Pick<Category, "name" | "type">[] }>("/api/categories");
  const [errors, setErrors] = useState<DraftErrors>({});
  const [search, setSearch] = useState("");

  const costsIn = (group: ProjectCostGroup) => project.costs.filter((cost) => cost.group === group);
  const placeIn = (group: ProjectCostGroup, costId = costsIn(group)[0]?.id ?? NEW_COST) => ({
    group,
    costId,
    currency: project.costs.find((cost) => cost.id === costId)?.planned_currency ?? null,
    amount: "", home: null, fee: "", category: null, payee: null, vat: null, invoices: LIKELIEST,
  });
  const [draft, setDraft] = useState<PaymentDraft>(() => ({
    tab: "paid", newName: "", date: localDateString(), accountId: null, picked: null, later: emptyCost("production"),
    ...placeIn("production"),
    ...(income && { currency: null }),
  }));
  const change = (next: Partial<PaymentDraft>) => {
    setErrors({});
    setDraft((current) => ({ ...current, ...next }));
  };

  const { tab } = draft;
  const have = tab === "have";
  const profit = projectProfit(project);
  const costId = income ? null : draft.costId;
  const cost = project.costs.find((item) => item.id === costId) ?? null;
  const partner = draft.group === "partners";
  const categories = (categoryData?.categories ?? []).filter((item) => item.type === type);
  const accounts = (accountData?.accounts ?? []).filter((account) => account.is_active);

  // ─── What the empty fields stand for ───────────────────────────────────────
  const currency = income || have ? null : draft.currency;
  const guess = currency && cost?.planned_rate && cost.planned_currency === currency
    ? homeAmountFromRate({
        originalAmount: draft.amount, rate: cost.planned_rate, rateBase: "original", feeAmount: draft.fee,
      })?.toFixed(2) ?? ""
    : "";
  const total = currency ? draft.home ?? guess : draft.amount;
  // As on the transaction form, a total worked out from a rate waits for the real one.
  const status = currency && draft.home === null ? "pending" as const : "cleared" as const;
  const suggestedCategory = defaults.categories[income ? "sale" : draft.group] ?? "";
  const category = draft.category ??
    (categories.some((item) => item.name === suggestedCategory) ? suggestedCategory : "");
  const lastPaid = project.payments.find((payment) => payment.cost_id === costId && payment.type === type);
  const payee = draft.payee ??
    (income ? project.client_name : lastPaid?.payee ?? (partner ? cost?.name ?? draft.newName : null)) ?? "";
  const suggestedAccountId = income ? defaults.sale_account_id : defaults.account_id;
  const accountId = draft.accountId ??
    accounts.find((account) => account.id === suggestedAccountId)?.id ?? NO_ACCOUNT;
  const { picked } = draft;
  const pickedVat = picked && (picked.vat_amount !== null
    ? savedVatDraft({ ...picked, vat_settlement: false })
    : picked.original_currency ? { choice: "none" as const, own: "" } : null);
  const vat = draft.vat ?? (have ? pickedVat : null) ??
    (cost || income ? plannedPaymentVat(project, profit, costId) : { choice: "none" as const, own: "" });

  // ─── The invoices it is for, which then set its VAT ────────────────────────
  // A refund can only be on a credit note, which is matched on the VAT page.
  const unpaid = books && tab !== "later" && !currency && !picked?.original_currency && !(have && picked?.is_refund)
    ? unpaidInvoices(books.invoices, { projectId: project.id, direction: income ? "sent" : "received", costId })
      // It can be on an invoice only once. Its amount there is changed on the VAT page.
      .filter(({ invoice }) => !have || !invoice.payments.some(({ id }) => id === picked?.id))
    : [];
  const forInvoices = draft.invoices.flatMap(({ id, amount }, index) => {
    const invoice = unpaid.find((item) => item.invoice.id === id)?.invoice ?? (index === 0 ? unpaid[0]?.invoice : undefined);
    return invoice ? [{ invoice, amount }] : [];
  });
  const isFor = forInvoices.map(({ invoice }) => invoice);
  const notFor = unpaid.filter(({ invoice }) => !isFor.includes(invoice));
  const paidOn = have && picked ? picked.date : draft.date;
  // Only what is on no invoice joins the project, but its invoices divide the whole payment.
  const partly = have && picked !== null && picked.amount < picked.whole_amount;
  const whole = partly ? books?.invoices.flatMap(({ payments }) => payments).find(({ id }) => id === picked.id) : undefined;
  const covered = books && isFor.length > 0 && (have ? picked : Number(draft.amount) > 0)
    ? previewSplit({
        id: have ? picked!.id : "draft-payment", type, amount: have ? picked!.whole_amount : Number(draft.amount),
        fee_amount: whole?.fee_amount ?? (have ? picked!.fee_amount : null),
        vat_amount: whole ? whole.vat_amount : have ? picked!.vat_amount : null,
        date: paidOn, payee, category, client_id: null, client_name: null, project_id: project.id, project_cost_id: costId,
        is_refund: have ? picked!.is_refund : false,
      }, forInvoices.map(({ invoice, amount }) => ({
        invoiceId: invoice.id, amount: amount === null ? undefined : typedPence(amount),
      })), books.invoices)
    : null;
  const invoicedVat = covered?.vat ?? null;
  const setInvoice = (index: number, next: Partial<PaymentDraft["invoices"][number]> | null) => change({
    invoices: forInvoices.map(({ invoice, amount }) => ({ id: invoice.id, amount }))
      .flatMap((row, at) => (at !== index ? [row] : next ? [{ ...row, ...next }] : [])),
  });
  /** Money received before an invoice counts the day it came in. */
  const early = income ? isFor.filter((invoice) => paidOn < invoice.vat_date) : [];

  // ─── What saving would do ──────────────────────────────────────────────────
  const check = (): {
    errors: DraftErrors;
    /** The project as it would become, known as soon as the money is. */
    next?: ApiProject;
    save?: { run: () => Promise<unknown>; done: { title: string; description: string } };
  } => {
    const found: DraftErrors = {};
    if (tab === "later") {
      const checked = costBody(draft.later, { vatOn, otherShares: otherShares(project) });
      if (!checked.body) return { errors: checked.errors };
      return {
        errors: found,
        next: withCost(project, checked.body),
        save: {
          run: () => send(`/api/projects/${project.id}/costs`, "POST", checked.body),
          done: { title: "Added to the plan", description: "Reports changes only when you pay it." },
        },
      };
    }
    const amount = have ? picked?.amount ?? 0 : Number(total);
    const fee = have ? picked?.fee_amount ?? 0 : currency ? Number(draft.fee) : 0;
    if (have && !picked) found.picked = "Choose a payment.";
    if (!have && !(Number(draft.amount) > 0)) found.amount = "Enter an amount.";
    if (currency && !(amount > 0)) found.home = `Enter the ${currencyWord(money.currency).toLowerCase()}.`;
    if (currency && amount > 0 && !(fee >= 0 && fee < amount)) found.fee = "The fee must be less than what left your account.";
    const checkedVat = currency
      ? { vatAmount: 0, vatSettlement: false }
      : isFor.length > 0
        ? { vatAmount: invoicedVat === null ? null : fromMinorUnits(invoicedVat), vatSettlement: false }
        : draftVat(vat, { amount, fee });
    if (vatOn && amount > 0 && "error" in checkedVat) found.vat = checkedVat.error;
    for (const { invoice, amount: typed } of forInvoices) {
      const problem = covered && amountProblem(typed ?? undefined, covered.matched.get(invoice.id) ?? 0);
      if (problem) found[`invoice-${invoice.id}`] = problem;
    }
    const moneyKnown = Object.keys(found).length === 0;
    if (!have && !draft.date) found.date = "Choose a date.";
    if (!have && !category) found.category = "Choose a category.";
    const isNew = costId === NEW_COST;
    if (isNew && !draft.newName.trim()) found.newName = "Enter a name.";
    if (!moneyKnown || "error" in checkedVat) return { errors: found };

    const newCost = isNew
      ? {
          group: draft.group,
          name: draft.newName.trim(),
          ...(vatOn && !currency && vat.choice === "standard"
            ? { vatMode: "plus" as const, vatRateBasisPoints: 2000 }
            : { vatMode: "none" as const, vatRateBasisPoints: null }),
        }
      : null;
    const place = {
      projectId: project.id,
      ...(newCost ? { newProjectCost: newCost } : { projectCostId: costId }),
    };
    // Left as filled in, the server puts on as much as fits at the moment it saves.
    const vatFields = forInvoices.length > 1 || forInvoices.some((row) => row.amount !== null)
      ? {
          invoiceMatches: [...covered!.matched].filter(([, part]) => part > 0)
            .map(([invoiceId, part]) => ({ invoiceId, amount: fromMinorUnits(part) })),
        }
      : isFor.length > 0 ? { invoiceId: isFor[0].id } : vatOn && !partly ? checkedVat : {};
    const payment: ApiProjectPayment = {
      id: "draft-payment", type, cost_id: newCost ? "draft" : costId, amount, whole_amount: amount, own_amount: amount,
      original_currency: have ? picked!.original_currency : currency,
      original_amount: have ? picked!.original_amount : currency ? Number(draft.amount) : null,
      fee_amount: fee || null,
      vat_amount: vatOn ? checkedVat.vatAmount : null, vat_settlement: false,
      date: draft.date, payee, category, notes: null, status: have ? "cleared" : status,
      is_refund: have ? picked!.is_refund : false,
    };
    const next: ApiProject = {
      ...project,
      costs: newCost
        ? [...project.costs, draftCost({
            ...newCost, plannedAmount: 0, currency: null, rate: null, plannedVatAmount: null, shareBasisPoints: 0,
          })]
        : project.costs,
      payments: [payment, ...project.payments],
    };
    if (Object.keys(found).length > 0) return { errors: found, next };
    if (have) {
      return {
        errors: found,
        next,
        save: {
          run: () => send(`/api/transactions/${picked!.id}`, "PATCH", { ...place, ...vatFields }),
          done: { title: "Added to the project", description: "It is the same transaction, so Reports has not changed." },
        },
      };
    }
    return {
      errors: found,
      next,
      save: {
        run: () => send("/api/transactions", "POST", {
          type, amount, status, date: draft.date, category, payee: payee.trim() || null,
          accountId: accountId === NO_ACCOUNT ? null : accountId,
          ...(currency && { originalCurrency: currency, originalAmount: Number(draft.amount), feeAmount: fee || null }),
          ...vatFields,
          ...place,
        }),
        done: { title: income ? "Payment added" : "Cost added", description: "It is in Transactions too." },
      },
    };
  };
  const checked = check();

  const submit = () => {
    setErrors(checked.errors);
    if (!checked.save) return false;
    void save(checked.save.run, checked.save.done).then((saved) => {
      if (!saved) return;
      onSaved(income ? null : tab === "later" ? draft.later.group : draft.group);
      onClose();
    });
    return true;
  };

  // ─── Payments already in Sika ──────────────────────────────────────────────
  const wanted = encodeURIComponent(useDebounce(search.trim(), 250));
  const { data: listed, error: listError } = useApiQuery<{ payments: ApiAttachablePayment[] }>(
    have ? `/api/projects/attachable-payments?type=${type}&search=${wanted}` : null,
  );
  const same = useSamePayment(tab === "paid" ? { type, amount: Number(total), date: draft.date } : null);
  const listedPayments = listed?.payments ?? [];
  const payments = picked && !listedPayments.some((payment) => payment.id === picked.id)
    ? [picked, ...listedPayments]
    : listedPayments;

  const converted = currency
    ? exchangeRate({ amount: total, feeAmount: draft.fee, originalAmount: draft.amount })
    : null;

  return (
    <FormDialog
      title={income ? "Money in" : "Add cost"}
      description={project.name}
      submit={income ? "Add payment" : "Add cost"}
      saving={saving}
      failure={failure}
      onSubmit={submit}
      onClose={onClose}
    >
      <Segmented<Tab>
        label="How to add it"
        hideLabel
        options={income
          ? [{ value: "paid", label: "New payment" }, { value: "have", label: "Already in Sika" }]
          : [
              { value: "paid", label: "Paid now" },
              { value: "have", label: "Already in Sika" },
              { value: "later", label: "Expected later" },
            ]}
        value={tab}
        onChange={(next) => change({ tab: next, vat: null })}
      />
      {!income && (
        <GroupChoice
          value={tab === "later" ? draft.later.group : draft.group}
          onChange={(group) => change({ ...placeIn(group), later: { ...emptyCost(group), name: draft.later.name } })}
        />
      )}

      {tab === "later" ? (
        <PlannedCostFields draft={draft.later} onChange={(later) => change({ later })} errors={errors} />
      ) : (
        <>
          {have && (
            <div className="space-y-2">
              <TextField
                label="Not on a project yet"
                placeholder="Search by name, category or note"
                value={search}
                onChange={setSearch}
              />
              <PaymentChoice
                payments={payments}
                empty={listError ?? (!listed
                  ? "Loading…"
                  : search ? "No payments match." : "Every payment is already on a project.")}
                picked={picked}
                onPick={(payment) => change({ picked: payment, vat: null })}
              />
              <FieldError>{errors.picked}</FieldError>
              {partly && (
                <p className="rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px] tabular-nums">
                  Only {money.plain(toMinorUnits(picked.amount))} joins the project. The rest of this{" "}
                  {money.plain(toMinorUnits(picked.whole_amount))} payment is on invoices, and counts where they belong.
                </p>
              )}
              {picked?.client_name && (
                <p className="rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px]">
                  This payment is tagged to {picked.client_name}. Joining the project takes that tag off, so it no
                  longer counts in {income ? "what they have paid you back" : "what they still owe you back"}.
                </p>
              )}
            </div>
          )}

          {!income && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="payment-cost">{partner ? "Who was paid" : "What it was for"}</Label>
                <Select value={draft.costId} onValueChange={(next) => change(placeIn(draft.group, next))}>
                  <SelectTrigger id="payment-cost"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {costsIn(draft.group).map((item) => (
                      <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
                    ))}
                    <SelectItem value={NEW_COST}>{partner ? "Someone new" : "Something new"}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {draft.costId === NEW_COST && (
                <TextField
                  label={partner ? "Their name" : "Name this cost"}
                  value={draft.newName}
                  onChange={(newName) => change({ newName })}
                  error={errors.newName}
                  maxLength={120}
                />
              )}
              {!have && (
                <CurrencyChoice
                  label="Paid in"
                  value={draft.currency}
                  onChange={(next) => change({ currency: next, home: null, fee: "" })}
                />
              )}
            </>
          )}

          {!have && (currency ? (
            <>
              <div className="grid grid-cols-2 items-end gap-3">
                <TextField
                  label={`${currencyWord(currency)} the supplier gets`}
                  type="money"
                  value={draft.amount}
                  onChange={(amount) => change({ amount })}
                  error={errors.amount}
                />
                <TextField
                  label={`${currencyWord(money.currency)} that left your account`}
                  type="money"
                  value={total}
                  onChange={(home) => change({ home })}
                  error={errors.home}
                />
              </div>
              <TextField
                label={`Transfer fee included in that (${currencySymbol(money.currency)}, optional)`}
                type="money"
                value={draft.fee}
                onChange={(fee) => change({ fee })}
                error={errors.fee}
                hint={converted && status === "pending"
                  ? `The ${currencyWord(money.currency).toLowerCase()} are worked out from the planned rate of ${
                      rateText(cost!.planned_rate!, currency)}. This is saved as pending until you enter the real total.`
                  : converted
                  ? `The project's cost is the full ${formatCurrency(Number(total), money.currency)}. The rate was ${
                      rateText(converted, currency)} to ${currencySymbol(money.currency)}1${Number(draft.fee) > 0 ? " before the fee" : ""}${
                      cost?.planned_rate ? `, and the plan used ${rateText(cost.planned_rate, currency)}` : ""}.`
                  : "Use the full amount from your account, with any Wise, Revolut or bank fee in it."}
              />
            </>
          ) : (
            <TextField
              label={`${income ? "Amount received" : "Total paid"} (${currencySymbol(money.currency)})`}
              type="money"
              large
              value={draft.amount}
              onChange={(amount) => change({ amount })}
              error={errors.amount}
            />
          ))}

          {unpaid.length > 0 && (
            <div className="space-y-2.5">
              {(forInvoices.length > 0 ? forInvoices : [null]).map((row, index) => (
                <div key={index} className="grid grid-cols-[minmax(0,1fr)_7.5rem] items-start gap-3">
                  <div className={cn("space-y-1.5", !covered && "col-span-2")}>
                    <Label htmlFor={`payment-invoice-${index}`}>{index === 0 ? "Which invoice is it for?" : "And which other one?"}</Label>
                    <Select
                      value={row?.invoice.id ?? NO_INVOICE}
                      onValueChange={(next) => (next === NO_INVOICE
                        ? index === 0 ? change({ invoices: [] }) : setInvoice(index, null)
                        : row ? setInvoice(index, { id: next, amount: null }) : change({ invoices: [{ id: next, amount: null }] }))}
                    >
                      <SelectTrigger id={`payment-invoice-${index}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {unpaid.filter(({ invoice }) => invoice === row?.invoice || !isFor.includes(invoice)).map(({ invoice, left }) => (
                          <SelectItem key={invoice.id} value={invoice.id}>{invoice.number}, {money.plain(left)} left</SelectItem>
                        ))}
                        <SelectItem value={NO_INVOICE}>{index === 0 ? "No invoice yet" : "No other invoice"}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {row && covered && (
                    <TextField
                      label="Amount for it (£)"
                      type="money"
                      value={row.amount ?? fromMinorUnits(covered.matched.get(row.invoice.id) ?? 0).toFixed(2)}
                      onChange={(amount) => setInvoice(index, { amount })}
                      error={(row.amount || errors[`invoice-${row.invoice.id}`])
                        ? amountProblem(row.amount ?? undefined, covered.matched.get(row.invoice.id) ?? 0)
                        : undefined}
                    />
                  )}
                </div>
              ))}
              {covered && covered.spare > 0 && notFor.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => change({
                    invoices: [...forInvoices.map(({ invoice, amount }) => ({ id: invoice.id, amount })), { id: notFor[0].invoice.id, amount: null }],
                  })}
                >
                  Put the rest on another invoice
                </Button>
              )}
            </div>
          )}
          {books && income && isFor.length === 0 && (
            <p className="text-xs text-muted-foreground">With no invoice yet, its VAT counts on the day you are paid.</p>
          )}
          {covered && (
            <div aria-live="polite" className="space-y-1.5 text-xs text-muted-foreground tabular-nums">
              <p>
                {invoicedVat !== null && `${money.plain(invoicedVat)} of it is VAT, from ${invoiceList(isFor)}. `}
                {early.length === 0
                  ? isFor.length > 1 ? "The invoices already count its VAT." : "The invoice already counts its VAT."
                  : isFor.length > 1
                    ? `The VAT for ${invoiceList(early)} counts on the day it was paid, because that is before the invoice date.`
                    : "It was paid before the invoice was dated, so its VAT counts on the day it was paid."}
              </p>
              {covered.spare > 0 && (
                <p>
                  {money.plain(covered.spare)} of it is on no invoice.
                  {invoicedVat === null && " Check the VAT in that part on the VAT page."}
                </p>
              )}
            </div>
          )}
          {vatOn && !currency && !partly && isFor.length === 0 && (!have || picked) && (
            <div>
              <VatFields
                draft={vat}
                onChange={(next) => change({ vat: next })}
                amount={have ? picked!.amount : draft.amount}
                fee={have ? picked!.fee_amount : null}
                type={type}
                onProject
              />
              <FieldError>{errors.vat && `${errors.vat}.`}</FieldError>
            </div>
          )}

          {!have && (
            <>
              <div className="grid grid-cols-2 items-start gap-3">
                <TextField label="Date" type="date" value={draft.date} onChange={(date) => change({ date })} error={errors.date} />
                <div className="space-y-1.5">
                  <Label htmlFor="payment-account">{income ? "Paid into" : "Paid from"}</Label>
                  <Select value={accountId} onValueChange={(next) => change({ accountId: next })}>
                    <SelectTrigger id="payment-account"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ACCOUNT}>Unassigned</SelectItem>
                      {accounts.map((account) => (
                        <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <TextField
                  label={income ? "Received from (optional)" : "Paid to (optional)"}
                  value={payee}
                  onChange={(next) => change({ payee: next })}
                  maxLength={200}
                />
                <div className="space-y-1.5">
                  <Label htmlFor="payment-category">Category</Label>
                  <Select value={category} onValueChange={(next) => change({ category: next })}>
                    <SelectTrigger id="payment-category" aria-invalid={errors.category ? true : undefined}>
                      <SelectValue placeholder="Choose one" />
                    </SelectTrigger>
                    <SelectContent>
                      {categories.map((item) => <SelectItem key={item.name} value={item.name}>{item.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <FieldError>{errors.category}</FieldError>
                </div>
              </div>
              {same && (
                <div role="status" className="space-y-2 rounded-xl border border-border/60 bg-secondary/40 p-3 text-sm">
                  <p>
                    <b className="font-semibold">
                      {money.plain(Math.round(same.amount * 100))} {income ? "from" : "to"} {same.payee || same.category}
                    </b>{" "}
                    on {formatCalendarDate(same.date)} is already in Sika. Adding it again would count it twice.
                  </p>
                  <Button type="button" variant="outline" size="sm" onClick={() => change({ tab: "have", picked: same, vat: null })}>
                    Use that one
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}

      <ProfitPreview project={project} next={checked.next ?? null} owed={income ? "client" : "you"} />
    </FormDialog>
  );
}

/** Looks for a payment of the same amount within a week, which a bank import may have brought in. */
function useSamePayment(payment: { type: string; amount: number; date: string } | null) {
  const url = useDebounce(
    payment && payment.amount > 0 && payment.date
      ? `/api/projects/same-payment?type=${payment.type}&amount=${payment.amount}&date=${payment.date}`
      : null,
    250,
  );
  const { data } = useApiQuery<{ payment: ApiAttachablePayment | null }>(url);
  return payment && data?.payment?.amount === payment.amount ? data.payment : null;
}

function PaymentChoice({
  payments,
  empty,
  picked,
  onPick,
}: {
  payments: ApiAttachablePayment[];
  empty: string;
  picked: ApiAttachablePayment | null;
  onPick: (payment: ApiAttachablePayment) => void;
}) {
  const money = useProjectMoney();
  if (payments.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div role="radiogroup" aria-label="Payments not on a project yet" className="max-h-64 space-y-1.5 overflow-y-auto p-0.5">
      {payments.map((payment) => {
        const selected = payment.id === picked?.id;
        return (
          <button
            key={payment.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onPick(payment)}
            className={cn(
              "flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "border-foreground/40 bg-secondary" : "border-border/80 bg-card hover:border-foreground/20",
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{payment.payee || payment.category}</span>
              <span className="block text-xs text-muted-foreground">{formatCalendarDate(payment.date)}</span>
            </span>
            <span className="flex-none text-right tabular-nums">
              <span className="block font-semibold">{money.plain(Math.round(payment.amount * 100))}</span>
              {payment.original_currency && payment.original_amount !== null && (
                <span className="block text-xs text-muted-foreground">
                  {formatOriginalAmount(payment.original_amount, payment.original_currency)}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
