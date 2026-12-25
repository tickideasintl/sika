"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Save, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiFetch, useApiQuery, useWorkspaceCurrency } from "@/hooks/use-api";
import { currencyLabel } from "@/lib/currency";
import type { DateOrder } from "@/lib/file-dates";
import { openQuestions, type ImportAnswers, type MatchQuestion } from "@/lib/import-matching";
import type { RefundSuggestion } from "@/lib/refund-suggestions";
import type { ApiFinancialAccount, ApiTransactionImportProfile } from "@/types";
import {
  analyzeTransactionImport,
  detectTransactionImportFormat,
  foreignCurrencyMessage,
  type TransactionImportField,
  type TransactionImportFormat,
  type TransactionImportMapping,
  UNMAPPED_IMPORT_COLUMN,
} from "@/lib/transaction-import";
import { analyzeStructuredTransactionImport } from "@/lib/structured-transaction-import";
import { ImportQuestions } from "./import-questions";
import { ImportRows } from "./import-rows";
import { formatDay } from "./match-description";

interface TransactionImportProps {
  onImported?: () => void;
}

interface ImportReview {
  ready: number;
  matched: number;
  matched_rows: number[];
  duplicates: number;
  duplicate_rows: number[];
  questions: MatchQuestion[];
  /** Rows that look like refunds. */
  refunds: (RefundSuggestion & { lineNumber: number })[];
  invalid: number;
}

/** Answers about records that are no longer there cannot be used, so those rows are asked about again. */
function currentAnswers(answers: ImportAnswers, questions: MatchQuestion[]): ImportAnswers {
  const options = new Map(questions.map(({ lineNumber, options }) => [String(lineNumber), options]));
  return Object.fromEntries(Object.entries(answers).filter(([line, { match }]) =>
    !match || options.get(line)?.some(({ id }) => id === match)));
}

function rowCount(count: number) {
  return `${count} row${count === 1 ? "" : "s"}`;
}

const SAMPLE_CSV = `date,amount,type,payee,category,notes
2026-03-01,45.50,expense,Corner Cafe,Food & Dining,Lunch
2026-03-02,1200.00,income,Employer,Salary,Monthly salary
2026-03-03,100.00,giving,Community Church,Tithe,Sunday giving`;

const FIELD_OPTIONS: { value: TransactionImportField; label: string; required?: boolean }[] = [
  { value: "date", label: "Date", required: true },
  { value: "amount", label: "Signed amount" },
  { value: "debit", label: "Debit / money out" },
  { value: "credit", label: "Credit / money in" },
  { value: "type", label: "Type" },
  { value: "category", label: "Category" },
  { value: "payee", label: "Payee / merchant" },
  { value: "notes", label: "Notes" },
  { value: "tags", label: "Tags" },
  { value: "externalId", label: "Bank reference" },
  { value: "originalCurrency", label: "Original currency" },
  { value: "originalAmount", label: "Original amount" },
  { value: "includedFee", label: "Fee already in the amount" },
  { value: "addedFee", label: "Fee charged on top" },
];

const DATE_ORDERS: { value: DateOrder; label: string }[] = [
  { value: "day", label: "Day first" },
  { value: "month", label: "Month first" },
];

const SHOWN_ISSUES = 5;

const NO_ACCOUNT = "__unassigned__";
const NO_PROFILE = "__no_profile__";

export function TransactionImport({ onImported }: TransactionImportProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileText, setFileText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [open, setOpen] = useState(false);
  const [mapping, setMapping] = useState<TransactionImportMapping>({});
  const [format, setFormat] = useState<TransactionImportFormat>("csv");
  const [accountId, setAccountId] = useState(NO_ACCOUNT);
  const [activeProfileId, setActiveProfileId] = useState(NO_PROFILE);
  const [profileName, setProfileName] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [dateOrder, setDateOrder] = useState<DateOrder>();
  const [review, setReview] = useState<ImportReview | null>(null);
  const [answers, setAnswers] = useState<ImportAnswers>({});
  const [problem, setProblem] = useState<string | null>(null);
  const reviewRef = useRef<HTMLDivElement | null>(null);
  const { toast } = useToast();
  const currency = useWorkspaceCurrency();
  const { data: accountData } = useApiQuery<{ accounts: ApiFinancialAccount[] }>(
    "/api/financial-accounts",
  );
  const accounts = accountData?.accounts ?? [];
  const profileQuery = useApiQuery<{ profiles: ApiTransactionImportProfile[] }>(
    accountId === NO_ACCOUNT
      ? null
      : `/api/transaction-import-profiles?accountId=${encodeURIComponent(accountId)}`,
  );
  const profiles = (profileQuery.data?.profiles ?? []).filter(
    (profile) => profile.account_id === accountId,
  );

  const analysis = useMemo(() => {
    if (!fileText) return null;

    try {
      return format === "csv"
        ? analyzeTransactionImport(fileText, mapping, currency, dateOrder)
        : analyzeStructuredTransactionImport(fileText, format, currency, dateOrder);
    } catch {
      return null;
    }
  }, [currency, dateOrder, fileText, format, mapping]);

  useEffect(() => {
    if (!review) return;
    reviewRef.current?.focus({ preventScroll: true });
    reviewRef.current?.scrollIntoView({ block: "start" });
  }, [review]);

  /** Anything that changes how the file is read makes the earlier check out of date. */
  const startOver = () => {
    setReview(null);
    setAnswers({});
    setProblem(null);
  };

  const handleImport = async (action: "preview" | "commit") => {
    if (!selectedFile || !analysis) return;

    setUploading(true);
    setProblem(null);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("action", action);
      formData.append("currency", currency);
      if (accountId !== NO_ACCOUNT) formData.append("accountId", accountId);
      if (analysis.dates.ambiguous) formData.append("dateOrder", analysis.dates.order);
      if (action === "commit") formData.append("answers", JSON.stringify(answers));
      for (const field of format === "csv" ? FIELD_OPTIONS : []) {
        const value = analysis.mappings[field.value];
        formData.append(
          `mapping:${field.value}`,
          value ?? UNMAPPED_IMPORT_COLUMN,
        );
      }

      const body = await apiFetch<ImportReview & {
        imported?: number;
        skipped?: number;
        transfers?: number;
        linked?: number;
      }>("/api/transactions/import", {
        method: "POST",
        body: formData,
      });

      if (action === "preview") {
        setAnswers((current) => currentAnswers(current, body.questions));
        setReview(body);
        return;
      }

      const { imported = 0, skipped = 0, duplicates = 0, matched = 0, transfers = 0, linked = 0 } = body;

      toast({
        title: "Import complete",
        description: [
          `${imported} transaction${imported === 1 ? "" : "s"} added`,
          transfers > 0 ? `${transfers} transfer${transfers === 1 ? "" : "s"}` : null,
          linked > 0 ? `${linked} matched to ones already in Sika` : null,
          matched > 0
            ? `${matched} recurring match${matched === 1 ? "" : "es"}`
            : null,
          duplicates > 0
            ? `${duplicates} duplicate${duplicates === 1 ? "" : "s"} skipped`
            : null,
          skipped > 0 ? `${skipped} invalid skipped` : null,
        ].filter(Boolean).join(" · "),
      });

      setOpen(false);
      setSelectedFile(null);
      setFileText("");
      setMapping({});
      setActiveProfileId(NO_PROFILE);
      setProfileName("");
      setDateOrder(undefined);
      startOver();
      onImported?.();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Failed to import transactions");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleFileSelected = async (file: File) => {
    try {
      const text = await file.text();
      const detectedFormat = detectTransactionImportFormat(file.name, text);
      const initialAnalysis = detectedFormat === "csv"
        ? analyzeTransactionImport(text, undefined, currency)
        : analyzeStructuredTransactionImport(text, detectedFormat, currency);
      setSelectedFile(file);
      setFileText(text);
      setFormat(detectedFormat);
      setMapping(initialAnalysis.mappings);
      setActiveProfileId(NO_PROFILE);
      setProfileName("");
      setDateOrder(undefined);
      startOver();
      setOpen(true);
    } catch (error) {
      toast({
        title: "Import failed",
        description: error instanceof Error ? error.message : "Unable to read transaction file",
        variant: "destructive",
      });
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const updateMapping = (field: TransactionImportField, value: string) => {
    startOver();
    setMapping({ ...analysis?.mappings, [field]: value === UNMAPPED_IMPORT_COLUMN ? null : value });
  };

  const selectProfile = (profileId: string) => {
    setActiveProfileId(profileId);
    startOver();
    if (profileId === NO_PROFILE) return;
    const profile = profiles.find((item) => item.id === profileId);
    if (profile) {
      setMapping(profile.mapping as TransactionImportMapping);
      setProfileName(profile.name);
    }
  };

  const saveProfile = async () => {
    if (accountId === NO_ACCOUNT || !profileName.trim() || !analysis) return;
    if (analysis.missingRequiredMappings.length > 0) {
      toast({
        title: "Cannot save mapping",
        description: "Map a date and an amount or debit/credit column first.",
        variant: "destructive",
      });
      return;
    }
    setSavingProfile(true);
    try {
      const result = await apiFetch<{ profile: ApiTransactionImportProfile }>(
        "/api/transaction-import-profiles",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: profileName.trim(),
            accountId,
            mapping: analysis.mappings,
          }),
        },
      );
      setActiveProfileId(result.profile.id);
      setProfileName(result.profile.name);
      profileQuery.refresh();
      toast({ title: "Mapping saved", description: "This account can reuse it next time." });
    } catch (error) {
      toast({
        title: "Could not save mapping",
        description: error instanceof Error ? error.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const deleteProfile = async () => {
    if (activeProfileId === NO_PROFILE) return;
    try {
      await apiFetch(`/api/transaction-import-profiles/${activeProfileId}`, {
        method: "DELETE",
      });
      setActiveProfileId(NO_PROFILE);
      setProfileName("");
      profileQuery.refresh();
      toast({ title: "Saved mapping deleted" });
    } catch (error) {
      toast({
        title: "Could not delete mapping",
        description: error instanceof Error ? error.message : "Unknown error",
        variant: "destructive",
      });
    }
  };

  const invalidRows = analysis?.previewRows.filter((row) => !row.valid) ?? [];
  const missingRequiredMappings = analysis?.missingRequiredMappings ?? [];
  const foreignCurrencies = analysis && foreignCurrencyMessage(analysis, currency);
  const canCheck = !!analysis && missingRequiredMappings.length === 0 && analysis.validRowCount > 0 && !uploading;
  const openRows = openQuestions(review?.questions ?? [], answers);
  const uncategorised = Object.values(answers).filter(({ refundCategory }) => refundCategory === "").length;
  const matchedLines = Object.keys(answers).filter((line) => answers[line].match).map(Number);
  const alreadyInSika = new Set([...(review?.duplicate_rows ?? []), ...matchedLines]).size;
  const newRows = (analysis?.validRowCount ?? 0) - alreadyInSika;
  const account = accounts.find(({ id }) => id === accountId);

  const downloadSample = () => {
    const blob = new Blob([SAMPLE_CSV], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "sika-transactions-sample.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <Button type="button" variant="outline" className="h-11" onClick={() => inputRef.current?.click()} disabled={uploading}>
        <Upload className="size-4" />
        Import transactions
      </Button>
      <Button type="button" variant="ghost" className="h-11" onClick={downloadSample}>
        <Download className="size-4" />
        Sample CSV
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.ofx,.qfx,.qif,.xml,text/csv,application/xml,text/xml"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileSelected(file);
        }}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileSpreadsheet className="size-5" />
              Review {format === "csv" ? "CSV" : format === "ofx" ? "OFX/QFX" : format === "qif" ? "QIF" : "CAMT.053"} import
            </DialogTitle>
            <DialogDescription>
              {review
                ? "Say what any repeated rows are and mark transfers and refunds, then import."
                : format === "csv"
                ? "Map a signed amount or separate debit and credit columns. Sika checks for payments it already has before importing."
                : "Review the bank transactions Sika found. Sika checks for payments it already has before importing."}
            </DialogDescription>
          </DialogHeader>

          {analysis && (
            <div className="space-y-6">
              {foreignCurrencies && (
                <p role="alert" className="rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense">
                  {foreignCurrencies}
                </p>
              )}
              {analysis.unstatedCurrencyRows > 0 && (
                <p className="rounded-xl border border-border/60 bg-muted/40 p-4 text-sm">
                  {analysis.unstatedCurrencyRows === analysis.validRowCount
                    ? "This file does not say which currency it uses. Its amounts"
                    : `${analysis.unstatedCurrencyRows} row${analysis.unstatedCurrencyRows === 1 ? " does" : "s do"} not say which currency they use. Their amounts`}
                  {" "}will be read as <strong className="font-semibold">{currencyLabel(currency)}</strong>.
                </p>
              )}
              {!review && analysis.layout && (
                <p className="rounded-xl border border-border/60 bg-muted/40 p-4 text-sm">
                  This looks like a <strong className="font-semibold">{analysis.layout}</strong>, so its columns are already matched. Check them before you continue.
                </p>
              )}
              {!review && analysis.dates.ambiguous && (
                <div className="flex flex-col gap-3 rounded-xl border border-obligation/30 bg-obligation-surface/60 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <p id="date-order">
                    {analysis.dates.mixed
                      ? "Some dates in this file only make sense day first and others only month first. Dates that do not fit your choice are left out."
                      : "The dates in this file could be read two ways."}
                    {analysis.dates.example && (
                      <>
                        {" "}<span className="tabular-nums">{analysis.dates.example.raw}</span> will be read as{" "}
                        <strong className="font-semibold tabular-nums">{formatDay(analysis.dates.example.date)}</strong>.
                      </>
                    )}
                  </p>
                  <div role="group" aria-labelledby="date-order" className="flex shrink-0 gap-2">
                    {DATE_ORDERS.map(({ value, label }) => (
                      <Button
                        key={value} type="button" size="sm" className="h-10 flex-1"
                        variant={analysis.dates.order === value ? "default" : "outline"}
                        aria-pressed={analysis.dates.order === value}
                        onClick={() => { setDateOrder(value); startOver(); }}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-border/60 p-4 sm:grid-cols-5">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Rows found</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{analysis.totalRows}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Ready to import</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{review ? newRows : analysis.validRowCount}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recurring matches</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-income">{review?.matched ?? "—"}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Already in Sika</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-obligation">{review ? alreadyInSika : "—"}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Left out</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-expense">{analysis.invalidRowCount}</p>
                </div>
              </div>

              {review && (
                <div ref={reviewRef} tabIndex={-1} className="scroll-mt-14 space-y-6 outline-none">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <p className="pr-10 sm:pr-0">{account ? <>From <strong className="font-semibold">{account.name}</strong></> : "Not assigned to an account"}</p>
                    <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => { setReview(null); setProblem(null); }}>
                      {format === "csv" ? "Change account or columns" : "Change account"}
                    </Button>
                  </div>
                  <ImportQuestions
                    open={openRows}
                    rows={new Map(analysis.validRows.map((row) => [row.lineNumber, row]))}
                    onAnswer={setAnswers}
                  />
                </div>
              )}

              {!review && <>
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-2">
                  <Label>Import into account</Label>
                  <Select value={accountId} onValueChange={(value) => {
                    setAccountId(value);
                    setActiveProfileId(NO_PROFILE);
                    setProfileName("");
                    startOver();
                  }}>
                    <SelectTrigger aria-label="Import account">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ACCOUNT}>Leave unassigned</SelectItem>
                      {accounts.map((account) => (
                        <SelectItem key={account.id} value={account.id}>
                          {account.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {format === "csv" && <div className="space-y-2">
                  <Label>Saved mapping</Label>
                  <Select
                    value={activeProfileId}
                    onValueChange={selectProfile}
                    disabled={accountId === NO_ACCOUNT}
                  >
                    <SelectTrigger aria-label="Saved import mapping">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_PROFILE}>Choose mapping</SelectItem>
                      {profiles.map((profile) => (
                        <SelectItem key={profile.id} value={profile.id}>
                          {profile.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>}
                {format === "csv" && FIELD_OPTIONS.map((field) => (
                  <div key={field.value} className="space-y-2">
                    <Label>{field.label}{field.required ? " *" : ""}</Label>
                    <Select
                      value={analysis.mappings[field.value] ?? UNMAPPED_IMPORT_COLUMN}
                      onValueChange={(value) => updateMapping(field.value, value)}
                    >
                      <SelectTrigger aria-label={`Column for ${field.label}`}>
                        <SelectValue placeholder="Select column" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={UNMAPPED_IMPORT_COLUMN}>Not mapped</SelectItem>
                        {analysis.headers.map((header) => (
                          <SelectItem key={header} value={header}>
                            {header}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>

              {format === "csv" && accountId !== NO_ACCOUNT && (
                <div className="flex flex-col gap-2 rounded-xl border border-border/60 p-4 sm:flex-row sm:items-end">
                  <div className="flex-1 space-y-2">
                    <Label htmlFor="profile-name">Mapping name</Label>
                    <Input
                      id="profile-name"
                      value={profileName}
                      onChange={(event) => setProfileName(event.target.value)}
                      placeholder="e.g. Current account export"
                      maxLength={100}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void saveProfile()}
                    disabled={savingProfile || !profileName.trim()}
                  >
                    <Save className="size-4" /> Save mapping
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Delete saved mapping"
                    onClick={() => void deleteProfile()}
                    disabled={activeProfileId === NO_PROFILE}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              )}

              {missingRequiredMappings.length > 0 && (
                <p className="text-sm text-expense">
                  Map required fields before importing: {missingRequiredMappings.join(", ")}
                </p>
              )}
              </>}

              <ImportRows
                rows={analysis.previewRows}
                review={review && {
                  ...review,
                  options: new Map(review.questions.map(({ lineNumber, options }) => [lineNumber, options])),
                  refunds: new Map(review.refunds.map(({ lineNumber, ...suggestion }) => [lineNumber, suggestion])),
                }}
                open={openRows}
                answers={answers}
                otherAccounts={account ? accounts.filter(({ id }) => id !== account.id) : []}
                onAnswer={setAnswers}
              />

              {invalidRows.length > 0 && missingRequiredMappings.length === 0 && (
                <div className="space-y-2 rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense">
                  <p className="font-medium">{rowCount(invalidRows.length)} will not be imported</p>
                  {invalidRows.slice(0, SHOWN_ISSUES).map((row) => (
                    <p key={row.lineNumber}>Row {row.lineNumber}: {row.errors.join(", ")}</p>
                  ))}
                  {invalidRows.length > SHOWN_ISSUES && <p>And {invalidRows.length - SHOWN_ISSUES} more.</p>}
                </div>
              )}

              {problem && (
                <div role="alert" className="flex flex-col gap-3 rounded-xl border border-expense/30 bg-expense-surface/60 p-4 text-sm text-expense sm:flex-row sm:items-center sm:justify-between">
                  <p>Nothing was imported. {problem}</p>
                  {review && (
                    <Button type="button" size="sm" variant="outline" className="h-10 shrink-0 text-foreground" onClick={() => void handleImport("preview")} disabled={uploading}>
                      Check again
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={uploading}>Cancel</Button>
            {review ? (
              <Button
                type="button" onClick={() => void handleImport("commit")}
                disabled={uploading || openRows.size > 0 || uncategorised > 0 || (newRows === 0 && matchedLines.length === 0)}
              >
                {uploading
                  ? "Importing..."
                  : openRows.size > 0
                    ? `Answer ${openRows.size} question${openRows.size === 1 ? "" : "s"} first`
                    : uncategorised > 0
                    ? `Choose what ${uncategorised === 1 ? "the refund is" : `${uncategorised} refunds are`} of first`
                    : newRows > 0
                      ? `Import ${rowCount(newRows)}`
                      : matchedLines.length > 0 ? "Save matches" : "Nothing new to import"}
              </Button>
            ) : (
              <Button type="button" onClick={() => void handleImport("preview")} disabled={!canCheck}>
                {uploading ? "Checking..." : "Check for repeats"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
