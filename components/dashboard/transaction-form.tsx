"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Loader2, Camera, ChevronDown } from "lucide-react";
import { countsAs } from "@sika/core/refunds";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  draftHomeAmount,
  EMPTY_FOREIGN_PAYMENT,
  type ForeignPaymentDraft,
  ForeignPaymentFields,
} from "./foreign-payment-fields";
import { ReceiptScanner } from "./receipt-scanner";
import { RefundHint } from "./refund-hint";
import { ClientPicker, NO_CLIENT } from "./clients/client-picker";
import { PaymentParts } from "@/components/dashboard/payment-parts";
import { ProjectPlaceFields } from "./projects/project-place-fields";
import {
  GivingPicker,
  NO_GIVING_DESIGNATION,
  NO_GIVING_RECIPIENT,
} from "./giving/giving-picker";
import { GivingSupportingDocuments } from "./giving/giving-supporting-documents";
import { TaggedCostVatFields } from "./vat/rebill-vat-fields";
import { VatFields } from "./vat/vat-fields";
import { useToast } from "@/hooks/use-toast";
import { useApiQuery, apiFetch, useWorkspaceCurrency } from "@/hooks/use-api";
import { useCountsByInvoice } from "@/hooks/use-invoices";
import { useRefundSuggestion } from "@/hooks/use-refund-suggestion";
import { useVatStartDate } from "@/hooks/use-vat";
import { formatCalendarDate, localDateOffsetString, localDateString } from "@/lib/civil-date";
import { currencySymbol } from "@/lib/foreign-payment";
import { invoiceList, type InvoiceRef } from "@/lib/invoices";
import { moneyTypeTone } from "@/lib/money-type";
import { NEW_COST, NO_PLACE, placeFields, type ProjectPlace, savedPlace } from "@/lib/project-place";
import { RECHARGE_VAT, rebillVatFields, savedRebillVat } from "@/lib/rebill";
import { REFUND_COPY } from "@/lib/refund-copy";
import { RECEIPT_IMAGE_NOT_KEPT_NOTICE, scannedAmounts, type ReceiptImageNotKept } from "@/lib/receipt-scan";
import { receiptUpdate } from "@/lib/receipt-update";
import { cn, formatCurrency } from "@/lib/utils";
import { draftVat, keptVatDraft, UNCHECKED_VAT, type VatDraft } from "@/lib/vat";
import type {
  ApiFinancialAccount,
  ApiTransaction,
  TransactionStatus,
  TransactionType,
  ApiPaymentPart,
} from "@/types";

const NO_ACCOUNT = "__unassigned__";
const NO_REVIEWER = "__unassigned_reviewer__";
const QUICK_CATEGORY_LIMIT = 6;

const TYPE_OPTIONS: { value: TransactionType; label: string }[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "giving", label: "Giving" },
];

type Reviewer = { userId: string; name: string };
type ReviewEvent = {
  id: string;
  action: "assigned" | "unassigned" | "reviewed" | "reopened";
  actor_name: string;
  assigned_to_name: string | null;
  created_at: string;
};

interface ApiCategory {
  id: string;
  name: string;
  type: TransactionType;
  color: string;
  icon: string | null;
  is_default: boolean;
  created_at: string | null;
}

interface ReceiptScanResult {
  amount?: number;
  currency?: string | null;
  date?: string;
  vendor?: string;
  category?: string;
  receiptUrl?: string | null;
  storageId?: string | null;
  imageNotKept?: ReceiptImageNotKept;
}

interface TransactionFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  transaction?: ApiTransaction | null;
  onSuccess?: () => void;
  defaultType?: TransactionType;
  defaultMode?: "manual" | "scan";
}

export function TransactionForm({
  open,
  onOpenChange,
  transaction,
  onSuccess,
  defaultType = "expense",
  defaultMode = "manual",
}: TransactionFormProps) {
  const { toast } = useToast();
  const homeCurrency = useWorkspaceCurrency();
  const vatOn = useVatStartDate() !== null;
  // Gate lookups on `open` so mounted-but-closed forms in page headers never
  // fire extra API requests on every dashboard navigation.
  const { data: catData } = useApiQuery<{ categories: ApiCategory[] }>(
    open ? "/api/categories" : null,
  );
  const { data: accountData } = useApiQuery<{ accounts: ApiFinancialAccount[] }>(
    open ? "/api/financial-accounts" : null,
  );
  const categories = catData?.categories;
  const accounts = accountData?.accounts ?? [];
  const { data: reviewerData } = useApiQuery<{ reviewers: Reviewer[] }>(
    open && transaction ? "/api/workspace-reviewers" : null,
  );
  const { data: historyData } = useApiQuery<{ events: ReviewEvent[] }>(
    open && transaction?.id ? `/api/transactions/${transaction.id}/review-history` : null,
  );

  const [loading, setLoading] = useState(false);
  const [categoryValidationAttempted, setCategoryValidationAttempted] = useState(false);
  const categoryErrorId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const originalAmountInput = useRef<HTMLInputElement>(null);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"manual" | "scan">(defaultMode);
  const [receiptStorageId, setReceiptStorageId] = useState<string | null>(null);
  const [imageNotKept, setImageNotKept] = useState<ReceiptImageNotKept | null>(null);
  const [hasScannedReceipt, setHasScannedReceipt] = useState(false);
  const [formData, setFormData] = useState({
    amount: "",
    foreign: null as ForeignPaymentDraft | null,
    /** Null until someone touches the VAT of a payment that is already saved. */
    vat: UNCHECKED_VAT as VatDraft | null,
    grossIncomeAmount: "",
    date: localDateString(),
    type: defaultType,
    isRefund: false,
    accountId: NO_ACCOUNT,
    status: "cleared" as TransactionStatus,
    assignedToUserId: NO_REVIEWER,
    category: "",
    payee: "",
    clientId: NO_CLIENT,
    rebillVat: RECHARGE_VAT,
    place: NO_PLACE as ProjectPlace,
    givingRecipientId: NO_GIVING_RECIPIENT,
    givingDesignationId: NO_GIVING_DESIGNATION,
    notes: "",
    tags: "",
  });

  const { foreign, place } = formData;
  const { data: lastCurrencyData } = useApiQuery<{ currency: string | null }>(
    open && foreign ? "/api/transactions/last-original-currency" : null,
  );
  const lastCurrency = lastCurrencyData?.currency ?? null;
  const originalCurrency = foreign?.currency ||
    (lastCurrency && lastCurrency !== homeCurrency ? lastCurrency : homeCurrency === "USD" ? "EUR" : "USD");
  const homeAmount = foreign?.rate ? draftHomeAmount(foreign) : formData.amount;
  const showVat = vatOn && formData.type !== "giving";
  const vatDraft = formData.vat ??
    (transaction ? keptVatDraft(transaction, { amount: homeAmount, fee: foreign?.fee }) : UNCHECKED_VAT);
  const countsByInvoice = useCountsByInvoice();
  const { data: invoiceData } = useApiQuery<{
    invoices: (InvoiceRef & { id: string; amount: number })[];
    parts: ApiPaymentPart[];
  }>(
    open && transaction && transaction.type !== "giving" ? `/api/transactions/${transaction.id}/invoices` : null,
  );
  const onInvoices = transaction && countsByInvoice ? invoiceData?.invoices ?? [] : [];
  const parts = transaction ? invoiceData?.parts ?? [] : [];
  const invoiced = onInvoices.reduce((sum, { amount }) => sum + amount, 0);
  const covered = invoiced > 0 && Number(homeAmount) - Number(foreign?.fee || 0) <= invoiced + 0.004;
  const isHmrcPayment = showVat && vatDraft.choice === "hmrc";
  const isRefund = formData.isRefund && !isHmrcPayment;
  const countedType = countsAs({ type: formData.type, isRefund });
  const isBilledCost = showVat && formData.type === "expense" && !isRefund && !isHmrcPayment && !place.projectId &&
    formData.clientId !== NO_CLIENT;
  const paymentVat = showVat ? draftVat(vatDraft, { amount: homeAmount, fee: foreign?.fee }) : null;
  // An amount worked out from a rate is a guess until the real one is entered.
  const status: TransactionStatus = foreign?.rate ? "pending" : formData.status;

  const refund = useRefundSuggestion(open && !isHmrcPayment ? {
    id: transaction?.id, type: formData.type, payee: formData.payee.trim() || null, notes: formData.notes.trim() || null,
    amount: Number(homeAmount) || 0, date: formData.date,
  } : null);
  const refundCopy = formData.type === "giving" || isHmrcPayment ? null : REFUND_COPY[formData.type];

  const todayDate = localDateString();
  const yesterdayDate = localDateOffsetString(-1);

  useEffect(() => {
    if (!open) return;

    setCategoryValidationAttempted(false);
    setImageNotKept(null);
    setHasScannedReceipt(false);
    if (transaction) {
      setFormData({
        amount: transaction.amount.toString(),
        foreign: transaction.original_currency
          ? {
              ...EMPTY_FOREIGN_PAYMENT,
              currency: transaction.original_currency,
              amount: transaction.original_amount?.toString() ?? "",
              fee: transaction.fee_amount?.toString() ?? "",
            }
          : null,
        vat: null,
        grossIncomeAmount: transaction.gross_income_amount?.toString() ?? "",
        date: transaction.date,
        type: transaction.type,
        isRefund: transaction.is_refund,
        accountId: transaction.account_id ?? NO_ACCOUNT,
        status: transaction.status,
        assignedToUserId: transaction.assigned_to_user_id ?? NO_REVIEWER,
        category: transaction.category,
        payee: transaction.payee ?? "",
        clientId: transaction.client_id ?? NO_CLIENT,
        rebillVat: transaction.client_id && transaction.type === "expense" ? savedRebillVat(transaction) : RECHARGE_VAT,
        place: savedPlace(transaction),
        givingRecipientId: transaction.giving_recipient_id ?? NO_GIVING_RECIPIENT,
        givingDesignationId: transaction.giving_designation_id ?? NO_GIVING_DESIGNATION,
        notes: transaction.notes ?? "",
        tags: transaction.tags.join(", "),
      });
      setReceiptStorageId(transaction.receipt_url ?? null);
      setMode("manual");
      return;
    }

    setFormData({
      amount: "",
      foreign: null,
      vat: UNCHECKED_VAT,
      grossIncomeAmount: "",
      date: localDateString(),
      type: defaultType,
      isRefund: false,
      accountId: NO_ACCOUNT,
      status: "cleared",
      assignedToUserId: NO_REVIEWER,
      category: "",
      payee: "",
      clientId: NO_CLIENT,
      rebillVat: RECHARGE_VAT,
      place: NO_PLACE,
      givingRecipientId: NO_GIVING_RECIPIENT,
      givingDesignationId: NO_GIVING_DESIGNATION,
      notes: "",
      tags: "",
    });
    setReceiptStorageId(null);
    setMode(defaultMode);
  }, [open, transaction, defaultType, defaultMode]);

  const filteredCategories = useMemo(
    () => (categories ?? []).filter((cat) => cat.type === countedType),
    [categories, countedType],
  );
  const refundType = countsAs({ type: formData.type, isRefund: true });
  // Imported payments can hold a category nobody has set up, which a new payment cannot use.
  const refundSuggestion = refund?.suggestion && {
    ...refund.suggestion,
    category: transaction || categories?.some((cat) => cat.type === refundType && cat.name === refund.suggestion!.category)
      ? refund.suggestion.category : null,
  };
  const showRefundHint = refundSuggestion && !(isRefund && (!refundSuggestion.category || refundSuggestion.category === formData.category));
  const quickCategories = useMemo(
    () => filteredCategories.slice(0, QUICK_CATEGORY_LIMIT),
    [filteredCategories],
  );
  const hasCategory = Boolean(formData.category) &&
    (Boolean(transaction) || filteredCategories.some((cat) => cat.name === formData.category));
  const showCategoryError = categoryValidationAttempted && !hasCategory;

  const handleScanComplete = (data: ReceiptScanResult) => {
    const expenseCategories = categories?.filter((cat) => cat.type === "expense") ?? [];
    const scannedCategory = expenseCategories.find((cat) => cat.name === data.category);
    const scanned = scannedAmounts(data, homeCurrency);
    setFormData((current) => {
      // A second scan replaces the first, so its gaps must not inherit the first receipt's details.
      const prev = hasScannedReceipt
        ? { ...current, amount: "", foreign: null, date: localDateString(), category: "", payee: "" }
        : current;
      return {
        ...prev,
        // Details typed before the scan must not outlive a total they do not belong to.
        amount: scanned.amount || (scanned.original || scanned.unreadCurrency ? "" : prev.amount),
        foreign: scanned.original
          ? { ...EMPTY_FOREIGN_PAYMENT, ...scanned.original }
          : scanned.amount || scanned.unreadCurrency ? null : prev.foreign,
        vat: UNCHECKED_VAT,
        date: data.date || prev.date,
        type: "expense",
        isRefund: false,
        place: prev.type === "expense" ? prev.place : { ...prev.place, costId: null },
        category: scannedCategory?.name ??
          (prev.type === "expense" && expenseCategories.some((cat) => cat.name === prev.category) ? prev.category : ""),
        payee: data.vendor || prev.payee,
      };
    });
    setHasScannedReceipt(true);
    if (scanned.unreadCurrency) {
      toast({
        title: "Check the amount",
        description: `The receipt's currency, ${scanned.unreadCurrency}, was not recognised. Enter the total yourself.`,
      });
    }

    const storageId = data.storageId ?? data.receiptUrl;
    setReceiptStorageId(storageId ?? null);
    setImageNotKept(data.imageNotKept ?? null);
    setMode("manual");
  };

  const saveTransaction = async (keepOpenForAnother: boolean) => {
    const amount = Number.parseFloat(homeAmount);
    if (Number.isNaN(amount) || amount <= 0) {
      toast({
        title: "Error",
        description: foreign?.rate ? "Enter a valid amount and rate" : "Enter a valid amount",
        variant: "destructive",
      });
      (foreign?.rate ? originalAmountInput : amountInput).current?.focus();
      return;
    }

    if (!hasCategory) {
      setCategoryValidationAttempted(true);
      categoryTrigger.current?.scrollIntoView({ block: "center" });
      categoryTrigger.current?.focus({ preventScroll: true });
      return;
    }

    const vat = showVat ? draftVat(vatDraft, { amount, fee: foreign?.fee }) : null;
    if (vat && "error" in vat) {
      toast({ title: "Check the VAT", description: vat.error, variant: "destructive" });
      return;
    }

    const project = placeFields(isHmrcPayment ? NO_PLACE : place, formData.type);
    if ("error" in project) {
      toast({ title: "Check the project", description: project.error, variant: "destructive" });
      return;
    }

    setLoading(true);
    try {
      const payload = {
        amount,
        ...vat,
        ...(foreign
          ? {
              originalCurrency,
              originalAmount: Number(foreign.amount),
              feeAmount: foreign.fee ? Number(foreign.fee) : null,
            }
          : transaction?.original_currency && { originalCurrency: null, originalAmount: null, feeAmount: null }),
        ...(formData.type === "income" && !isRefund && !isHmrcPayment && {
          grossIncomeAmount: formData.grossIncomeAmount ? Number(formData.grossIncomeAmount) : null,
        }),
        date: formData.date,
        type: formData.type,
        isRefund,
        accountId: formData.accountId === NO_ACCOUNT ? null : formData.accountId,
        status,
        ...(transaction && { needsReview: false }),
        ...(transaction && {
          assignedToUserId:
            formData.assignedToUserId === NO_REVIEWER ? null : formData.assignedToUserId,
        }),
        category: formData.category,
        payee: formData.payee || null,
        // Explicit null rather than undefined so clearing the field on an edit
        // actually detaches the client instead of being read as "unchanged".
        clientId:
          formData.type === "giving" || formData.clientId === NO_CLIENT || project.projectId
            ? null
            : formData.clientId,
        ...(isBilledCost && rebillVatFields("at_cost", formData.rebillVat)),
        ...project,
        givingRecipientId:
          formData.type === "giving" && formData.givingRecipientId !== NO_GIVING_RECIPIENT
            ? formData.givingRecipientId
            : null,
        givingDesignationId:
          formData.type === "giving" &&
          formData.givingRecipientId !== NO_GIVING_RECIPIENT &&
          formData.givingDesignationId !== NO_GIVING_DESIGNATION
            ? formData.givingDesignationId
            : null,
        notes: formData.notes || null,
        tags: formData.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        ...receiptUpdate(receiptStorageId, transaction),
      };

      if (transaction?.id) {
        await apiFetch(`/api/transactions/${transaction.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch("/api/transactions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      }

      toast({
        title: "Saved",
        description: transaction ? "Transaction updated" : "Transaction added",
      });

      onSuccess?.();

      if (keepOpenForAnother && !transaction) {
        setCategoryValidationAttempted(false);
        setReceiptStorageId(null);
        setImageNotKept(null);
        setHasScannedReceipt(false);
        setFormData((prev) => ({
          ...prev,
          amount: "",
          foreign: prev.foreign && { ...EMPTY_FOREIGN_PAYMENT, currency: originalCurrency },
          vat: UNCHECKED_VAT,
          rebillVat: RECHARGE_VAT,
          grossIncomeAmount: "",
          payee: "",
          // Naming the same new cost again would add it twice.
          place: prev.place.costId === NEW_COST ? NO_PLACE : prev.place,
          notes: "",
          tags: "",
        }));
        requestAnimationFrame(() => amountInput.current?.focus());
      } else {
        onOpenChange(false);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to save transaction";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    await saveTransaction(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{transaction ? "Edit transaction" : "Add transaction"}</DialogTitle>
          <DialogDescription>
            {transaction ? "Update this ledger entry." : "Pick a type, amount, and category."}
          </DialogDescription>
        </DialogHeader>

        {!transaction && mode === "scan" ? (
          <ReceiptScanner onScanComplete={handleScanComplete} onCancel={() => setMode("manual")} />
        ) : (
          <form ref={formRef} onSubmit={handleSubmit} className="space-y-4">
            {imageNotKept && (
              <p role="status" className="rounded-xl bg-secondary p-3 text-sm">
                {RECEIPT_IMAGE_NOT_KEPT_NOTICE[imageNotKept]}
              </p>
            )}

            <div className="space-y-1.5">
              <Label id="transaction-type-label">Type</Label>
              <div
                role="radiogroup"
                aria-labelledby="transaction-type-label"
                className="grid grid-cols-3 gap-1.5 rounded-xl border border-border bg-secondary/40 p-1"
              >
                {TYPE_OPTIONS.map((option) => {
                  const active = formData.type === option.value;
                  const tone = moneyTypeTone(option.value);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() =>
                        setFormData((prev) => {
                          if (prev.type === option.value) return prev;
                          return {
                            ...prev,
                            type: option.value,
                            isRefund: false,
                            foreign: prev.foreign && option.value === "income"
                              ? { ...prev.foreign, fee: "" }
                              : prev.foreign,
                            vat: option.value === "giving" ? UNCHECKED_VAT : prev.vat,
                            place: { ...prev.place, costId: null },
                            category: "",
                            givingRecipientId: NO_GIVING_RECIPIENT,
                            givingDesignationId: NO_GIVING_DESIGNATION,
                          };
                        })
                      }
                      className={cn(
                        "flex min-h-10 items-center justify-center rounded-[9px] text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? cn(tone.surface, tone.text, "font-semibold")
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="amount">
                {foreign
                  ? `Total that ${formData.type === "income" ? "arrived in" : "left"} your account (${currencySymbol(homeCurrency)})`
                  : "Amount"}
              </Label>
              <Input
                ref={amountInput}
                id="amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                placeholder="0.00"
                autoFocus={!transaction}
                enterKeyHint="next"
                className="h-12 text-lg font-semibold tabular-nums"
                value={homeAmount}
                readOnly={Boolean(foreign?.rate)}
                onChange={(e) => setFormData((prev) => ({ ...prev, amount: e.target.value }))}
                required
              />
              {foreign?.rate ? (
                <p className="text-xs text-muted-foreground">
                  Worked out from the rate. Saved as pending until you enter the real total.
                </p>
              ) : foreign && transaction?.status === "pending" ? (
                <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                  <p>
                    {formData.status === "pending"
                      ? "Pending. Enter the real total once your account shows it."
                      : "Will be marked as cleared when you save."}
                  </p>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-8 px-0 text-xs"
                    onClick={() => setFormData((prev) => ({
                      ...prev,
                      status: prev.status === "pending" ? "cleared" : "pending",
                    }))}
                  >
                    {formData.status === "pending" ? "This is the real total" : "Keep it pending"}
                  </Button>
                </div>
              ) : null}
              {!foreign && !isHmrcPayment && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-8 px-0 text-muted-foreground"
                  onClick={() => {
                    setFormData((prev) => ({ ...prev, foreign: EMPTY_FOREIGN_PAYMENT }));
                    requestAnimationFrame(() => originalAmountInput.current?.focus());
                  }}
                >
                  {formData.type === "income" ? "Received in another currency?" : "Paid in another currency?"}
                </Button>
              )}
            </div>

            {foreign && (
              <ForeignPaymentFields
                draft={foreign}
                onChange={(draft) => setFormData((prev) => ({ ...prev, foreign: draft }))}
                onRemove={() => {
                  setFormData((prev) => ({ ...prev, foreign: null }));
                  requestAnimationFrame(() => amountInput.current?.focus());
                }}
                currency={originalCurrency}
                lastCurrency={lastCurrency}
                homeCurrency={homeCurrency}
                homeAmount={homeAmount}
                type={formData.type}
                amountInput={originalAmountInput}
              />
            )}

            {onInvoices.length > 0 && (
              <p className="rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px] tabular-nums">
                {covered ? "This is" : `${formatCurrency(invoiced, "GBP")} of this is`} on{" "}
                {invoiceList(onInvoices)}, which sets its VAT. To change that, open the{" "}
                {onInvoices.every((row) => row.credits_invoice_id) ? "credit note" : "invoice"} on the VAT page.
              </p>
            )}
            {showVat && !covered && (
              <VatFields
                draft={vatDraft}
                onChange={(vat: VatDraft) => setFormData((prev) => ({ ...prev, vat }))}
                amount={homeAmount}
                fee={foreign?.fee}
                type={formData.type}
                allowHmrc={!foreign && formData.clientId === NO_CLIENT && !place.projectId}
              />
            )}

            {refundCopy && (
              <div className="flex items-start justify-between gap-4 rounded-xl border border-border/60 p-3">
                <div className="space-y-1">
                  <Label htmlFor="is-refund">{refundCopy.label}</Label>
                  <p id="is-refund-effect" className="text-xs text-muted-foreground">
                    {refundCopy.effect}
                    {isRefund && !transaction?.is_refund && refund && refund.set_aside > 0 &&
                      ` ${formatCurrency(refund.set_aside, homeCurrency)} was set aside for giving from this, and goes back.`}
                  </p>
                </div>
                <Switch
                  id="is-refund"
                  aria-describedby="is-refund-effect"
                  className="mt-0.5"
                  checked={isRefund}
                  onCheckedChange={(checked) => setFormData((prev) => ({
                    ...prev,
                    isRefund: checked,
                    category: transaction && checked === transaction.is_refund ? transaction.category : "",
                  }))}
                />
              </div>
            )}
            {showRefundHint && (
              <RefundHint
                suggestion={refundSuggestion}
                ask={!isRefund}
                onUse={(category) => setFormData((prev) => ({ ...prev, isRefund: true, category }))}
              />
            )}

            {formData.type === "income" && !isRefund && !isHmrcPayment && (
              <details open={formData.grossIncomeAmount ? true : undefined} className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">Gross income for stewardship (optional)</summary>
                <div className="mt-2 space-y-1.5">
                  <Label htmlFor="gross-income-amount">Gross income</Label>
                  <Input
                    id="gross-income-amount"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0.01"
                    value={formData.grossIncomeAmount}
                    onChange={(e) => setFormData((prev) => ({ ...prev, grossIncomeAmount: e.target.value }))}
                  />
                  <p className="text-xs text-muted-foreground">
                    Used by gross-basis plans only. This does not change the deposit.
                    {showVat && " Leave VAT out of it."}
                  </p>
                </div>
              </details>
            )}

            <div className="space-y-2">
              <Label htmlFor="category">{isRefund && refundCopy ? refundCopy.category : "Category"}</Label>
              {quickCategories.length > 0 && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick categories">
                  {quickCategories.map((cat) => {
                    const selected = formData.category === cat.name;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          setFormData((prev) => ({ ...prev, category: cat.name }))
                        }
                        className={cn(
                          "min-h-8 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-foreground/30 bg-secondary text-foreground"
                            : "border-border/80 bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                        )}
                      >
                        {cat.name}
                      </button>
                    );
                  })}
                </div>
              )}
              <Select
                value={formData.category}
                onValueChange={(value) => setFormData((prev) => ({ ...prev, category: value }))}
              >
                <SelectTrigger
                  ref={categoryTrigger}
                  id="category"
                  aria-required="true"
                  aria-label="Category"
                  aria-invalid={showCategoryError || undefined}
                  aria-describedby={showCategoryError ? categoryErrorId : undefined}
                >
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {filteredCategories.map((cat) => (
                    <SelectItem key={cat.id} value={cat.name}>
                      {cat.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id={categoryErrorId} role="alert" className="text-sm text-destructive empty:m-0">
                {showCategoryError ? "Please select a category" : ""}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="payee">Payee or merchant (optional)</Label>
              <Input
                id="payee"
                value={formData.payee}
                onChange={(e) => setFormData((prev) => ({ ...prev, payee: e.target.value }))}
                placeholder="e.g. Corner Cafe, Tesco, Community Church"
                maxLength={200}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="group" aria-label="Quick date">
                <button
                  type="button"
                  aria-pressed={formData.date === todayDate}
                  onClick={() => setFormData((prev) => ({ ...prev, date: todayDate }))}
                  className={cn(
                    "min-h-8 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    formData.date === todayDate
                      ? "border-foreground/30 bg-secondary text-foreground"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  Today
                </button>
                <button
                  type="button"
                  aria-pressed={formData.date === yesterdayDate}
                  onClick={() => setFormData((prev) => ({ ...prev, date: yesterdayDate }))}
                  className={cn(
                    "min-h-8 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    formData.date === yesterdayDate
                      ? "border-foreground/30 bg-secondary text-foreground"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  Yesterday
                </button>
                {formData.date !== todayDate && formData.date !== yesterdayDate && (
                  <span className="px-1.5 text-xs text-muted-foreground tabular-nums">
                    {formatCalendarDate(formData.date)}
                  </span>
                )}
              </div>

              {!transaction && !receiptStorageId && (
                <Button type="button" variant="outline" size="sm" onClick={() => setMode("scan")}>
                  <Camera className="size-3.5" />
                  Scan receipt
                </Button>
              )}
            </div>

            {receiptStorageId && (
              <div className="flex items-center justify-between gap-3 rounded-[0.6875rem] border border-border/60 p-3">
                <p className="text-sm text-muted-foreground">Receipt attached</p>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={loading}
                  onClick={() => setReceiptStorageId(null)}
                >
                  Remove receipt
                </Button>
              </div>
            )}

            <details
              className="group rounded-xl border border-border/60"
              open={transaction ? true : undefined}
              onInvalid={(event) => { event.currentTarget.open = true; }}
            >
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
                More details
                <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="space-y-4 border-t border-border/60 p-3">
                <div className="space-y-2">
                  <Label htmlFor="date">Date</Label>
                  <Input
                    id="date"
                    type="date"
                    value={formData.date}
                    onChange={(e) => setFormData((prev) => ({ ...prev, date: e.target.value }))}
                    required
                  />
                </div>

                {transaction && (
                  <div className="space-y-2">
                    <Label>Review owner</Label>
                    <Select
                      value={formData.assignedToUserId}
                      onValueChange={(value) =>
                        setFormData((previous) => ({ ...previous, assignedToUserId: value }))
                      }
                    >
                      <SelectTrigger aria-label="Transaction review owner"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_REVIEWER}>Unassigned</SelectItem>
                        {(reviewerData?.reviewers ?? []).map((reviewer) => (
                          <SelectItem key={reviewer.userId} value={reviewer.userId}>
                            {reviewer.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Account (optional)</Label>
                    <Select
                      value={formData.accountId}
                      onValueChange={(value) => setFormData((prev) => ({ ...prev, accountId: value }))}
                      disabled={transaction?.status === "reconciled"}
                    >
                      <SelectTrigger aria-label="Financial account">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_ACCOUNT}>Unassigned</SelectItem>
                        {accounts.map((account) => (
                          <SelectItem key={account.id} value={account.id}>
                            {account.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label>Status</Label>
                    <Select
                      value={status}
                      onValueChange={(value: TransactionStatus) =>
                        setFormData((prev) => ({ ...prev, status: value }))
                      }
                      disabled={transaction?.status === "reconciled" || Boolean(foreign?.rate)}
                    >
                      <SelectTrigger aria-label="Transaction status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pending">Pending</SelectItem>
                        <SelectItem value="cleared">Cleared</SelectItem>
                        {transaction?.status === "reconciled" && (
                          <SelectItem value="reconciled">Reconciled</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {formData.type === "giving" ? (
                  <GivingPicker
                    recipientId={formData.givingRecipientId}
                    designationId={formData.givingDesignationId}
                    onRecipientChange={(value) => setFormData((prev) => ({
                      ...prev,
                      givingRecipientId: value,
                      givingDesignationId: NO_GIVING_DESIGNATION,
                    }))}
                    onDesignationChange={(value) => setFormData((prev) => ({
                      ...prev,
                      givingDesignationId: value,
                    }))}
                  />
                ) : !isHmrcPayment && (
                  <>
                    <PaymentParts parts={parts} currency={homeCurrency} />
                    <ProjectPlaceFields
                      place={place}
                      type={formData.type}
                      onChange={(next) => setFormData((prev) => ({ ...prev, place: next }))}
                    />
                    {!place.projectId && (
                      <ClientPicker
                        value={formData.clientId}
                        onChange={(value) => setFormData((prev) => ({
                          ...prev,
                          clientId: value,
                          // A choice made for one client says nothing about the next.
                          rebillVat: transaction && transaction.type === "expense" && value === transaction.client_id
                            ? savedRebillVat(transaction)
                            : RECHARGE_VAT,
                        }))}
                      />
                    )}
                    {isBilledCost && (
                      <TaggedCostVatFields
                        paymentId={transaction?.id ?? null}
                        draft={formData.rebillVat}
                        onChange={(rebillVat) => setFormData((prev) => ({ ...prev, rebillVat }))}
                        amount={homeAmount}
                        vatAmount={paymentVat && "vatAmount" in paymentVat ? paymentVat.vatAmount : null}
                      />
                    )}
                  </>
                )}

                <div className="space-y-2">
                  <Label htmlFor="notes">Notes (optional)</Label>
                  <Textarea
                    id="notes"
                    rows={3}
                    value={formData.notes}
                    onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
                    placeholder="Optional note"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="tags">Tags (optional)</Label>
                  <Input
                    id="tags"
                    value={formData.tags}
                    onChange={(e) => setFormData((prev) => ({ ...prev, tags: e.target.value }))}
                    placeholder="tax-deductible, reimbursable, vacation"
                  />
                </div>

                {(formData.type === "giving" || transaction?.type === "giving") && (
                  transaction?.id ? (
                    <div className="space-y-2">
                      {formData.type !== "giving" && (
                        <p className="text-xs text-muted-foreground">
                          Remove all supporting documents before changing this gift to another type.
                        </p>
                      )}
                      <GivingSupportingDocuments transactionId={transaction.id} />
                    </div>
                  ) : (
                    <p className="rounded-xl border border-dashed p-4 text-xs text-muted-foreground">
                      Save this gift, then edit it to add receipts, acknowledgement letters, or payment evidence.
                    </p>
                  )
                )}
              </div>
            </details>

            {transaction && (historyData?.events.length ?? 0) > 0 && (
              <div className="space-y-2 rounded-xl border border-border/70 bg-secondary/20 p-4">
                <p className="text-sm font-medium">Review history</p>
                <div className="space-y-2">
                  {historyData!.events.map((event) => (
                    <p key={event.id} className="text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{event.actor_name}</span>{" "}
                      {event.action === "assigned"
                        ? `assigned this to ${event.assigned_to_name}`
                        : event.action === "unassigned"
                          ? "removed the reviewer"
                          : event.action === "reviewed"
                            ? "marked this reviewed"
                            : "reopened review"}{" "}
                      · {new Date(event.created_at).toLocaleString()}
                    </p>
                  ))}
                </div>
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => onOpenChange(false)}
                disabled={loading}
              >
                Cancel
              </Button>
              {!transaction && (
                <Button
                  type="button"
                  variant="secondary"
                  className="h-11"
                  onClick={() => {
                    if (formRef.current && !formRef.current.reportValidity()) return;
                    void saveTransaction(true);
                  }}
                  disabled={loading}
                >
                  Save &amp; add another
                </Button>
              )}
              <Button type="submit" className="h-11" disabled={loading}>
                {loading && <Loader2 className="size-4 animate-spin" />}
                {transaction ? "Save changes" : "Add transaction"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
