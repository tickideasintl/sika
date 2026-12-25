/**
 * Where each part of a payment counts. This is the one rule that projects, clients,
 * statements and forms share:
 *
 *   - The part on an invoice counts where that invoice belongs: its project, or its client
 *     when it is on no project.
 *   - The rest counts where the payment itself is, which can be nowhere. The rest is what
 *     no invoice covers, and anything on an invoice that belongs nowhere.
 *   - A transfer fee goes with what no invoice covers, or with the largest part when
 *     invoices cover everything else.
 *
 * The parts always add up to the payment, in money, in VAT, in fees and in the original
 * currency. Works in whole units, pence for pounds.
 */

/** A project and what it was for there, or a client. All null is neither. */
export interface PaymentPlace {
  projectId: string | null;
  costId: string | null;
  clientId: string | null;
}

export interface MatchedPart {
  invoiceId: string;
  amount: number;
  /** What the invoice says is VAT in it. */
  vat: number;
  /** Null when it counts wherever the payment does. */
  place: PaymentPlace | null;
  /** Money paid back to a client for a credit note. */
  isRefund?: boolean;
}

export interface WholePayment {
  /** With its fee. */
  amount: number;
  fee: number;
  /** Null when nobody has checked. */
  vat: number | null;
  /** In the smallest unit of its own currency. */
  original: number | null;
  place: PaymentPlace;
  /** All of it was paid back to a client, whether or not a credit note says so. */
  isRefund?: boolean;
}

export interface PaymentPart {
  place: PaymentPlace;
  amount: number;
  fee: number;
  /** Null when nobody has checked, for any of it that no invoice covers. */
  vat: number | null;
  original: number | null;
  /** How much counts here because the payment is here. The rest does because its invoices are. */
  own: number;
  invoiceIds: string[];
  /** The part of it paid back to a client, and the VAT in that. */
  refunded: { amount: number; vat: number };
}

export const NOWHERE: PaymentPlace = { projectId: null, costId: null, clientId: null };

const placeKey = ({ projectId, costId, clientId }: PaymentPlace) => JSON.stringify([projectId, costId, clientId]);

export const samePlace = (one: PaymentPlace, other: PaymentPlace) => placeKey(one) === placeKey(other);

/** Divide a whole by size. Rounding the running total makes the parts add up exactly. */
function divide(whole: number, sizes: readonly number[]): number[] {
  const all = BigInt(sizes.reduce((sum, size) => sum + size, 0));
  const two = BigInt(2);
  let size = 0;
  let given = 0;
  return sizes.map((own) => {
    size += own;
    const upTo = all === BigInt(0) ? 0 : Number((two * BigInt(whole) * BigInt(size) + all) / (two * all));
    const part = upTo - given;
    given = upTo;
    return part;
  });
}

/**
 * The VAT in each part and in what no invoice covers, which comes last. Invoices decide
 * their own. While they are hidden a payment's VAT can be changed to something they do not
 * allow, and it is then divided by size instead.
 */
function divideVat(vat: number, matches: readonly MatchedPart[], rest: number): number[] {
  const left = vat - matches.reduce((sum, match) => sum + match.vat, 0);
  return left >= 0 && left <= rest
    ? [...matches.map((match) => match.vat), left]
    : divide(vat, [...matches.map(({ amount }) => amount), rest]);
}

/** A payment as one part for each place it counts, largest first. */
export function paymentParts(payment: WholePayment, matches: readonly MatchedPart[]): PaymentPart[] {
  const rest = Math.max(0, payment.amount - payment.fee - matches.reduce((sum, { amount }) => sum + amount, 0));
  const sizes = [...matches.map(({ amount }) => amount), rest];
  // Nobody has checked the rest, but an invoice still says what is VAT in its own part.
  const vat = payment.vat !== null ? divideVat(payment.vat, matches, rest)
    : [...matches.map((match) => (rest > 0 ? match.vat : null)), null];
  // The fee never reached the other side, so it holds none of the original amount.
  const original = payment.original === null ? null : divide(payment.original, sizes);

  const parts = new Map<string, PaymentPart>();
  const add = (place: PaymentPlace, index: number, { fee = 0, match }: { fee?: number; match?: MatchedPart }) => {
    const amount = sizes[index] + fee;
    if (amount === 0) return;
    const key = placeKey(place);
    const part = parts.get(key) ?? {
      place, amount: 0, fee: 0, vat: 0, original: original && 0, own: 0, invoiceIds: [], refunded: { amount: 0, vat: 0 },
    };
    parts.set(key, {
      place,
      amount: part.amount + amount,
      fee: part.fee + fee,
      vat: part.vat === null || vat[index] === null ? null : part.vat + vat[index],
      original: original && (part.original ?? 0) + original[index],
      own: part.own + (match?.place ? 0 : amount),
      invoiceIds: match ? [...part.invoiceIds, match.invoiceId] : part.invoiceIds,
      refunded: match?.isRefund || payment.isRefund
        ? { amount: part.refunded.amount + sizes[index], vat: part.refunded.vat + (match?.vat ?? vat[index] ?? 0) }
        : part.refunded,
    });
  };
  const heldAt = new Map<string, number>();
  const keys = matches.map((match) => placeKey(match.place ?? payment.place));
  keys.forEach((key, index) => heldAt.set(key, (heldAt.get(key) ?? 0) + sizes[index]));
  const largest = Math.max(...heldAt.values());
  const feeOn = rest > 0 || matches.length === 0 ? matches.length : keys.findIndex((key) => heldAt.get(key) === largest);
  matches.forEach((match, index) => add(match.place ?? payment.place, index, { match, fee: index === feeOn ? payment.fee : 0 }));
  add(payment.place, matches.length, { fee: feeOn === matches.length ? payment.fee : 0 });
  return [...parts.values()].sort((one, other) => other.amount - one.amount);
}
