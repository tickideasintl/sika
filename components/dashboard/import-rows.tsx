"use client";

import { useState } from "react";
import { countsAs } from "@sika/core/refunds";
import { RefundHint } from "@/components/dashboard/refund-hint";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApiQuery } from "@/hooks/use-api";
import { formatOriginalAmount } from "@/lib/foreign-payment";
import type { ImportAnswer, ImportAnswers, MatchOption } from "@/lib/import-matching";
import { formatSignedAmount, paymentTone } from "@/lib/money-type";
import { REFUND_COPY } from "@/lib/refund-copy";
import type { RefundSuggestion } from "@/lib/refund-suggestions";
import type { TransactionImportPreviewRow } from "@/lib/transaction-import";
import { cn, formatCurrency } from "@/lib/utils";
import type { ApiFinancialAccount, TransactionType } from "@/types";
import { describeMatch, formatDay } from "./match-description";

const BEFORE_CHECK = 6;
const PAGE = 25;
const AS_IS = "__as_is__";
const REFUND = "__refund__";
const TYPE_LABELS = { income: "Income", expense: "Expense", giving: "Giving" };

interface ImportRowsProps {
  rows: TransactionImportPreviewRow[];
  /** What the check found, or null before it has run. */
  review: {
    duplicate_rows: number[];
    matched_rows: number[];
    options: Map<number, MatchOption[]>;
    refunds: Map<number, RefundSuggestion>;
  } | null;
  open: Map<number, MatchOption>;
  answers: ImportAnswers;
  /** The accounts a row can be a transfer with. Empty when the file has no account. */
  otherAccounts: ApiFinancialAccount[];
  onAnswer: (change: (answers: ImportAnswers) => ImportAnswers) => void;
}

export function ImportRows({ rows, review, open, answers, otherAccounts, onAnswer }: ImportRowsProps) {
  const [limit, setLimit] = useState(PAGE);
  const { data: categoryData } = useApiQuery<{ categories: { id: string; name: string; type: TransactionType }[] }>(
    review ? "/api/categories" : null,
  );
  const shown = rows.slice(0, review ? limit : BEFORE_CHECK);

  const status = (row: TransactionImportPreviewRow) => {
    const line = row.lineNumber;
    const answer = answers[line];
    const undo = (
      <Button
        type="button" size="sm" variant="ghost" className="h-10"
        aria-label={`Undo the answer for row ${line}`}
        onClick={() => onAnswer((current) => {
          const next = { ...current };
          delete next[line];
          return next;
        })}
      >
        Undo
      </Button>
    );
    if (!row.normalized) return <span className="text-expense">{row.errors.join(", ")}</span>;
    if (!review) return <span className="text-muted-foreground">{TYPE_LABELS[row.normalized.type]}</span>;
    if (answer?.match) {
      const option = review.options.get(line)?.find(({ id }) => id === answer.match);
      return (
        <span className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-xs text-muted-foreground">
            Same as {option ? describeMatch(option) : "one already in Sika"}
          </span>
          {undo}
        </span>
      );
    }
    if (open.has(line)) return <span className="text-obligation">Needs an answer above</span>;
    if (review.duplicate_rows.includes(line)) return <span className="text-muted-foreground">Already imported, skipped</span>;
    const { type } = row.normalized;
    const incoming = type === "income";
    const isRefund = answer?.refundCategory !== undefined;
    const answerAs = (rest: ImportAnswer) => onAnswer((current) => ({
      ...current, [line]: { declined: current[line]?.declined, ...rest },
    }));
    const suggestion = isRefund || answer?.transferAccountId ? undefined : review.refunds.get(line);
    return (
      <span className="block space-y-2">
      <span className="flex items-center gap-2">
        {otherAccounts.length > 0 || type !== "giving" ? (
          <Select
            value={isRefund ? REFUND : answer?.transferAccountId ?? AS_IS}
            onValueChange={(value) => answerAs(
              value === AS_IS ? {} : value === REFUND ? { refundCategory: "" } : { transferAccountId: value },
            )}
          >
            <SelectTrigger aria-label={`Record row ${line} as`}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={AS_IS}>
                {TYPE_LABELS[row.normalized.type]}{review.matched_rows.includes(line) ? ", recurring" : ""}
              </SelectItem>
              {type !== "giving" && <SelectItem value={REFUND}>{incoming ? "Refund" : "Refund to a client"}</SelectItem>}
              {otherAccounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  Transfer {incoming ? "from" : "to"} {account.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span>{review.matched_rows.includes(line) ? "Recurring match" : TYPE_LABELS[row.normalized.type]}</span>
        )}
        {Boolean(answer?.declined?.length) && undo}
      </span>
      {isRefund && type !== "giving" && (
        <Select value={answer.refundCategory} onValueChange={(refundCategory) => answerAs({ refundCategory })}>
          <SelectTrigger aria-label={`${REFUND_COPY[type].category}, row ${line}`}>
            <SelectValue placeholder={REFUND_COPY[type].category} />
          </SelectTrigger>
          <SelectContent>
            {[...new Set([
              ...(answer.refundCategory ? [answer.refundCategory] : []),
              ...(categoryData?.categories ?? []).filter((category) => category.type === countsAs({ type, isRefund })).map(({ name }) => name),
            ])].map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {suggestion && <RefundHint suggestion={suggestion} ask onUse={(refundCategory) => answerAs({ refundCategory })} />}
      </span>
    );
  };

  return (
    <section aria-labelledby="import-rows" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="import-rows" className="text-sm font-semibold">{review ? "Rows" : "Preview"}</h3>
        <p className="text-xs tabular-nums text-muted-foreground">Showing {shown.length} of {rows.length} rows</p>
      </div>
      {review && (
        <p className="text-sm text-muted-foreground">
          {otherAccounts.length > 0
            ? "If a row is money moved between your own accounts, choose the other account. It then counts as neither income nor spending."
            : "To mark rows as transfers, choose the account this file is from and have at least two accounts in Sika."}
          {" "}For a refund, choose that and what it was for. It then lowers that category.
        </p>
      )}
      <ul className="divide-y divide-border/60 rounded-xl border border-border/60">
        {shown.map((row) => {
          const item = row.normalized;
          const refundCategory = answers[row.lineNumber]?.refundCategory;
          return (
            <li
              key={row.lineNumber}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_17rem]"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{item?.payee || item?.notes || `Row ${row.lineNumber}`}</p>
                <p className="truncate text-xs text-muted-foreground tabular-nums">
                  {[
                    `Row ${row.lineNumber}`,
                    item ? formatDay(item.date) : row.mapped.date,
                    refundCategory ?? (item && item.category !== "Uncategorized" ? item.category : null),
                    item?.fee ? `Includes ${formatCurrency(item.fee)} fee` : null,
                    item?.payee ? item.notes : null,
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className={cn("text-right font-semibold tabular-nums", item && paymentTone({ type: item.type, is_refund: refundCategory !== undefined }).text)}>
                {item ? formatSignedAmount(item.type, item.amount) : "—"}
                {item?.originalCurrency && item.originalAmount != null && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    {formatOriginalAmount(item.originalAmount, item.originalCurrency)}
                  </span>
                )}
              </div>
              <div className="col-span-2 min-w-0 sm:col-span-1">{status(row)}</div>
            </li>
          );
        })}
      </ul>
      {review && rows.length > shown.length && (
        <Button type="button" variant="outline" className="h-10 w-full" onClick={() => setLimit((current) => current + PAGE)}>
          Show {Math.min(PAGE, rows.length - shown.length)} more
        </Button>
      )}
    </section>
  );
}
