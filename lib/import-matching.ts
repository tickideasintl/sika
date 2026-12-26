/**
 * What an imported row might already be in Sika.
 *
 * - misdated: an earlier import of this row, with day and month swapped
 * - transfer: a recorded transfer whose side in this account has no file row yet
 * - payment: a transaction typed into this account
 * - unassigned: a transaction typed in without an account
 * - side: the matching transaction in another account, so together a transfer
 */
export type MatchKind = "misdated" | "transfer" | "payment" | "unassigned" | "side";

export interface MatchOption {
  /** The kind and the record it points at, such as "side:<transaction id>". */
  id: string;
  kind: MatchKind;
  date: string;
  amount: number;
  /** Days between the two dates. */
  distance: number;
  type: "income" | "expense" | "giving" | null;
  payee: string | null;
  category: string | null;
  notes: string | null;
  accountName: string | null;
  /** For a transfer or the other side of one, the account that is not being imported into. */
  otherAccountId: string | null;
  otherAccountName: string | null;
  /** Why it cannot be matched, in a sentence for the user. */
  blocked: string | null;
  /** Something to know before saying yes. */
  note: string | null;
}

export interface MatchQuestion {
  lineNumber: number;
  options: MatchOption[];
}

export interface ImportAnswer {
  /** The option this row is the same as. */
  match?: string;
  /** Options the user said are something else. */
  declined?: string[];
  /** Record the row as a transfer to or from this account. */
  transferAccountId?: string;
  /** It is a refund, of money in this category. */
  refundCategory?: string;
}

export type ImportAnswers = Record<string, ImportAnswer>;

/** Marks the expense recorded for the fee of a file row whose transfer has this fingerprint. */
export function feeFingerprint(fingerprint: string) {
  return `${fingerprint}:fee`;
}

const RANK: Record<MatchKind, number> = { misdated: 0, transfer: 1, payment: 2, unassigned: 3, side: 4 };

/** Payments a few days apart can be the same one: banks post later than people type. */
export const MATCH_WINDOW_DAYS = 5;

/**
 * The questions still to answer, one option per row. Each record is offered to
 * the row nearest to it, so two rows are never asked about the same one at once.
 */
export function openQuestions(questions: MatchQuestion[], answers: ImportAnswers) {
  const used = new Set(Object.values(answers).flatMap(({ match }) => (match ? [match] : [])));
  const pairs = questions
    .filter(({ lineNumber }) => !answers[lineNumber]?.match)
    .flatMap(({ lineNumber, options }) =>
      options
        .filter(({ id }) => !used.has(id) && !answers[lineNumber]?.declined?.includes(id))
        .map((option) => ({ lineNumber, option })))
    .sort((a, b) =>
      RANK[a.option.kind] - RANK[b.option.kind]
      || a.option.distance - b.option.distance
      || a.lineNumber - b.lineNumber);
  const open = new Map<number, MatchOption>();
  for (const { lineNumber, option } of pairs) {
    if (open.has(lineNumber) || used.has(option.id)) continue;
    open.set(lineNumber, option);
    used.add(option.id);
  }
  return open;
}
