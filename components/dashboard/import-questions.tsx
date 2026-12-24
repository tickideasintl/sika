"use client";

import { Button } from "@/components/ui/button";
import type { ImportAnswers, MatchKind, MatchOption } from "@/lib/import-matching";
import type { TransactionImportValidatedRow } from "@/lib/transaction-import";
import { formatCurrency } from "@/lib/utils";
import { describeMatch, formatDay } from "./match-description";

const SHOWN = 5;

const QUESTIONS: Record<MatchKind, { ask: string; yes: string; no: string; effect: string }> = {
  payment: {
    ask: "Is this the one you already entered?",
    yes: "Yes, the same one",
    no: "No, a different one",
    effect: "Yes keeps your entry and adds nothing.",
  },
  unassigned: {
    ask: "Is this the one you already entered?",
    yes: "Yes, the same one",
    no: "No, a different one",
    effect: "Your entry has no account yet. Yes keeps it, puts it in this account, and adds nothing.",
  },
  transfer: {
    ask: "Is this the transfer you already recorded?",
    yes: "Yes, the same one",
    no: "No, a different one",
    effect: "Yes keeps that transfer and adds nothing.",
  },
  side: {
    ask: "Is this the other side of a transfer?",
    yes: "Yes, match them",
    no: "No, not related",
    effect: "Yes turns the two into one transfer, which is not income or spending.",
  },
  misdated: {
    ask: "Was this imported earlier with the wrong date?",
    yes: "Yes, correct the date",
    no: "No, a different one",
    effect: "Yes changes the date of the one already in Sika and adds nothing.",
  },
};

export function ImportQuestions({ open, rows, onAnswer }: {
  open: Map<number, MatchOption>;
  rows: Map<number, TransactionImportValidatedRow>;
  onAnswer: (change: (answers: ImportAnswers) => ImportAnswers) => void;
}) {
  const questions = [...open].sort(([a], [b]) => a - b);
  if (questions.length === 0) return null;

  const answer = (items: [number, MatchOption][], same: boolean) => onAnswer((current) => {
    const next = { ...current };
    for (const [line, { id }] of items) {
      next[line] = same
        ? { match: id }
        : { ...next[line], declined: [...(next[line]?.declined ?? []), id] };
    }
    return next;
  });
  const matchable = questions.filter(([, { blocked }]) => !blocked);

  return (
    <section aria-labelledby="import-questions" className="space-y-3 rounded-xl border border-obligation/30 bg-obligation-surface/60 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 id="import-questions" className="text-sm font-semibold">
            {questions.length} row{questions.length === 1 ? "" : "s"} may already be in Sika
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">Nothing is matched until you say so.</p>
        </div>
        {questions.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {matchable.length > 1 && (
              <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => answer(matchable, true)}>
                Yes to all {matchable.length}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => answer(questions, false)}>
              No to all {questions.length}
            </Button>
          </div>
        )}
      </div>
      <ul className="space-y-3">
        {questions.slice(0, SHOWN).map(([line, option]) => {
          const row = rows.get(line);
          if (!row) return null;
          const { ask, yes, no, effect } = QUESTIONS[option.kind];
          return (
            <li key={line} className="space-y-3 rounded-lg border border-border/60 bg-background p-4">
              <p className="text-sm font-medium">{ask}</p>
              <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[7rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">Row {line}</dt>
                <dd className="break-words tabular-nums">
                  {[
                    formatDay(row.date),
                    `${formatCurrency(row.amount)} ${row.type === "income" ? "in" : "out"}`,
                    row.payee, row.notes,
                  ].filter(Boolean).join(" · ")}
                </dd>
                <dt className="text-muted-foreground">Already in Sika</dt>
                <dd className="break-words tabular-nums">{describeMatch(option)}</dd>
              </dl>
              <p className={option.blocked ? "text-sm text-expense" : "text-sm text-muted-foreground"}>
                {option.blocked ? `This cannot be matched. ${option.blocked}` : [effect, option.note].filter(Boolean).join(" ")}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                {!option.blocked && (
                  <Button type="button" className="h-10" onClick={() => answer([[line, option]], true)}>{yes}</Button>
                )}
                <Button type="button" variant="outline" className="h-10" onClick={() => answer([[line, option]], false)}>{no}</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {questions.length > SHOWN && (
        <p className="text-sm text-muted-foreground">{questions.length - SHOWN} more after these.</p>
      )}
    </section>
  );
}
