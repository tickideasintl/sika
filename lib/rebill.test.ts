import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RebillShapeError,
  assertRebillShape,
  billFor,
  clientBalance,
  expectedRecoveryForPayment,
  expectsRecovery,
  isPassThrough,
  normaliseRebillVat,
  normaliseRebillAmount,
  rollUpClient,
  splitWorkspaceCosts,
  sumCredits,
  sumRollups,
  type FrontedPayment,
  type RebillVat,
} from "./rebill";

// ─── Mode semantics ──────────────────────────────────────────────────────────

test("bundled is a pass-through that expects no separate recovery", () => {
  // The distinction the whole feature turns on: a retainer already covers a
  // bundled cost, so counting it as recoverable would invent a leak.
  assert.equal(isPassThrough("bundled"), true);
  assert.equal(expectsRecovery("bundled"), false);

  assert.equal(isPassThrough("at_cost"), true);
  assert.equal(expectsRecovery("at_cost"), true);

  assert.equal(isPassThrough("none"), false);
  assert.equal(expectsRecovery("none"), false);
});

// ─── Shape invariants ────────────────────────────────────────────────────────

test("a rebill mode without a client is rejected", () => {
  assert.throws(
    () => assertRebillShape({ rebillMode: "at_cost", clientId: null, rebillAmount: null }),
    RebillShapeError,
  );
});

test("a fixed rebill without an amount is rejected", () => {
  assert.throws(
    () => assertRebillShape({ rebillMode: "fixed", clientId: "c1", rebillAmount: null }),
    RebillShapeError,
  );
});

test("own overhead needs no client", () => {
  assert.doesNotThrow(() =>
    assertRebillShape({ rebillMode: "none", clientId: null, rebillAmount: null }),
  );
});

test("a rebill amount is dropped on every mode but fixed", () => {
  // A mode change must not fail on a value the form had no reason to clear.
  assert.equal(normaliseRebillAmount("at_cost", 60), null);
  assert.equal(normaliseRebillAmount("bundled", 60), null);
  assert.equal(normaliseRebillAmount("none", 60), null);
  assert.equal(normaliseRebillAmount("fixed", 60), 60);
  assert.equal(normaliseRebillAmount("fixed", undefined), null);
});

// ─── Expected recovery ───────────────────────────────────────────────────────

test("at_cost recovers what was actually paid, not what was scheduled", () => {
  // A hosting bill that went up recovers the higher figure without anyone
  // having to remember to edit the schedule.
  assert.equal(expectedRecoveryForPayment("at_cost", 47.5, null), 47.5);
});

test("fixed recovers its own price regardless of what the cost was", () => {
  assert.equal(expectedRecoveryForPayment("fixed", 40, 60), 60);
});

test("bundled and own overhead recover nothing on a line of their own", () => {
  assert.equal(expectedRecoveryForPayment("bundled", 40, null), 0);
  assert.equal(expectedRecoveryForPayment("none", 40, null), 0);
});

// ─── Client rollup ───────────────────────────────────────────────────────────

const payment = (
  amountPaid: number,
  rebillMode: FrontedPayment["rebillMode"],
  rebillAmount: number | null = null,
): FrontedPayment => ({ amountPaid, rebillMode, rebillAmount });

const amounts = (...values: number[]) => values.map((amount) => ({ amount }));

test("a marked-up domain shows the markup as margin", () => {
  const rollup = rollUpClient({
    payments: [payment(40, "fixed", 60)],
    taggedExpenses: [],
    taggedIncome: amounts(60),
  });

  assert.equal(rollup.fronted, 40);
  assert.equal(rollup.received, 60);
  assert.equal(rollup.expectedRecovery, 60);
  assert.equal(rollup.notYetRecovered, 0);
  assert.equal(rollup.margin, 20);
});

test("a cost paid but not yet billed reads as not yet recovered", () => {
  const rollup = rollUpClient({
    payments: [payment(40, "at_cost")],
    taggedExpenses: [],
    taggedIncome: [],
  });

  assert.equal(rollup.notYetRecovered, 40);
  assert.equal(rollup.margin, -40);
});

test("a bundled cost never reads as a leak", () => {
  // The retainer covers it, so there is nothing outstanding even though money
  // went out and none came back against that line.
  const rollup = rollUpClient({
    payments: [payment(40, "bundled")],
    taggedExpenses: [],
    taggedIncome: [],
  });

  assert.equal(rollup.fronted, 40, "it still eats margin");
  assert.equal(rollup.expectedRecovery, 0);
  assert.equal(rollup.notYetRecovered, 0);
  // Nothing is outstanding and yet the client is down £40. Any view that picks
  // its wording from `notYetRecovered` alone will call this a credit.
  assert.equal(rollup.margin, -40);
});

test("an annual renewal settled a month late leaves no residue", () => {
  // The reason recovery is cumulative rather than per-month: a November domain
  // paid back in December must not read as a permanent leak.
  const rollup = rollUpClient({
    payments: [payment(40, "at_cost")],
    taggedExpenses: [],
    taggedIncome: amounts(40),
  });

  assert.equal(rollup.notYetRecovered, 0);
  assert.equal(rollup.margin, 0);
});

test("overpayment never turns into negative outstanding", () => {
  const rollup = rollUpClient({
    payments: [payment(40, "at_cost")],
    taggedExpenses: [],
    taggedIncome: amounts(100),
  });

  assert.equal(rollup.notYetRecovered, 0, "floored at zero");
  assert.equal(rollup.margin, 60);
});

test("a tagged expense counts as recoverable at cost", () => {
  const unpaid = rollUpClient({
    payments: [],
    taggedExpenses: amounts(250),
    taggedIncome: amounts(100),
  });

  assert.equal(unpaid.fronted, 250);
  assert.equal(unpaid.expectedRecovery, 250);
  assert.equal(unpaid.notYetRecovered, 150);
  assert.equal(unpaid.margin, -150);

  const paid = rollUpClient({
    payments: [],
    taggedExpenses: amounts(250),
    taggedIncome: amounts(1000),
  });

  assert.equal(paid.fronted, 250);
  assert.equal(paid.expectedRecovery, 250);
  assert.equal(paid.notYetRecovered, 0);
  assert.equal(paid.margin, 750);
});

test("settled at-cost services plus standalone tagged expenses align Fronted and Expected", () => {
  const rollup = rollUpClient({
    payments: [
      payment(402.3, "at_cost"),
      payment(276.94, "at_cost"),
      payment(402.3, "at_cost"),
      payment(276.94, "at_cost"),
      payment(402.3, "at_cost"),
      payment(276.94, "at_cost"),
      payment(402.3, "at_cost"),
      payment(276.94, "at_cost"),
      payment(402.3, "at_cost"),
      payment(276.94, "at_cost"),
    ],
    taggedExpenses: amounts(402.3, 276.94, 402.3, 276.94),
    taggedIncome: amounts(3382),
  });

  assert.equal(rollup.fronted, 4754.68);
  assert.equal(rollup.received, 3382);
  assert.equal(rollup.expectedRecovery, 4754.68);
  assert.equal(rollup.notYetRecovered, 1372.68);
  assert.equal(rollup.margin, -1372.68);
});

test("a retainer against bundled, marked-up, and tagged costs nets out correctly", () => {
  // The realistic case: monthly retainer, hosting bundled into it, a domain
  // rebilled with a markup, plus a one-off licence bought for them.
  const rollup = rollUpClient({
    payments: [payment(40, "bundled"), payment(12, "fixed", 20)],
    taggedExpenses: amounts(99),
    taggedIncome: amounts(450, 20),
  });

  assert.equal(rollup.fronted, 151);
  assert.equal(rollup.received, 470);
  assert.equal(rollup.expectedRecovery, 119, "marked-up domain plus at-cost tagged expense");
  assert.equal(rollup.notYetRecovered, 0);
  assert.equal(rollup.margin, 319);
});

test("totals round rather than accumulating float error", () => {
  const rollup = rollUpClient({
    payments: [payment(0.1, "at_cost"), payment(0.2, "at_cost")],
    taggedExpenses: [],
    taggedIncome: [],
  });

  assert.equal(rollup.fronted, 0.3);
  assert.equal(rollup.expectedRecovery, 0.3);
});

// ─── Totals across clients ───────────────────────────────────────────────────

test("an overpaying client does not cancel another's genuine shortfall", () => {
  // Each client's notYetRecovered is floored before summing, so credit on one
  // account cannot hide a real gap on another.
  const owing = rollUpClient({
    payments: [payment(300, "at_cost")],
    taggedExpenses: [],
    taggedIncome: [],
  });
  const paidUp = rollUpClient({
    payments: [payment(50, "at_cost")],
    taggedExpenses: [],
    taggedIncome: amounts(500),
  });

  const totals = sumRollups([owing, paidUp]);

  assert.equal(totals.notYetRecovered, 300);
  assert.equal(totals.fronted, 350);
  assert.equal(totals.received, 500);
});

test("summing empty rollups gives zeroes, not NaN", () => {
  const totals = sumRollups([]);

  assert.equal(totals.fronted, 0);
  assert.equal(totals.received, 0);
  assert.equal(totals.notYetRecovered, 0);
  assert.equal(totals.monthlyFronted, 0);
});

test("monthly commitment totals when rows carry it", () => {
  const base = rollUpClient({ payments: [], taggedExpenses: [], taggedIncome: [] });

  const totals = sumRollups([
    { ...base, monthlyFronted: 10.1 },
    { ...base, monthlyFronted: 20.2 },
  ]);

  assert.equal(totals.monthlyFronted, 30.3);
});

// ─── Workspace split ─────────────────────────────────────────────────────────

test("net cost is overhead plus whatever never came back", () => {
  const split = splitWorkspaceCosts({ overhead: 200, passThrough: 500, recovered: 300 });

  assert.equal(split.netCost, 400, "200 own + 200 unrecovered");
  assert.equal(split.passThrough, 500, "the gross figure is never netted away");
});

test("an overpaying client does not make overhead look cheaper", () => {
  const split = splitWorkspaceCosts({ overhead: 200, passThrough: 100, recovered: 500 });

  assert.equal(split.netCost, 200);
});

test("the ledger keeps both sides in full", () => {
  // The stance this feature is built on: recovery is income and the cost is an
  // expense. Anything that returns a single netted figure has broken it.
  const split = splitWorkspaceCosts({ overhead: 0, passThrough: 40, recovered: 40 });

  assert.equal(split.passThrough, 40);
  assert.equal(split.recovered, 40);
  assert.equal(split.netCost, 0);
});

// ─── VAT on the client's bill ────────────────────────────────────────────────

const plus: RebillVat = { vatMode: "plus", vatRateBasisPoints: 2000 };
const included: RebillVat = { vatMode: "included", vatRateBasisPoints: 2000 };
const none: RebillVat = { vatMode: "none", vatRateBasisPoints: null };

test("each choice bills what the design says", () => {
  const bill = (cost: FrontedPayment, vatPaid: number | null, vat?: RebillVat) => billFor({ ...cost, vatPaid, vat });
  const cases: [FrontedPayment, number | null, RebillVat | undefined, number, number | null][] = [
    // A train ticket for your own trip, then a hotel whose VAT you reclaim.
    [payment(100, "at_cost"), 0, plus, 120, 20],
    [payment(120, "at_cost"), 20, plus, 120, 20],
    // Hosting that was theirs to pay for.
    [payment(120, "at_cost"), 0, none, 120, 0],
    [payment(12, "fixed", 15), 2, plus, 18, 3],
    [payment(12, "fixed", 15), 2, included, 15, 2.5],
    [payment(12, "fixed", 15), 2, none, 15, 0],
    // Nobody has chosen, so the bill is what it was before Sika asked.
    [payment(100, "at_cost"), 20, undefined, 100, null],
    [payment(12, "fixed", 15), 2, undefined, 15, null],
    // VAT nobody has checked counts as none.
    [payment(120, "at_cost"), null, plus, 144, 24],
    // Import VAT on its own costs nothing, so there is nothing to recharge.
    [payment(56, "at_cost"), 56, plus, 0, 0],
    // A retainer already covers it.
    [payment(40, "bundled"), 0, plus, 0, null],
    // Halves of a penny go up, once.
    [payment(0.03, "at_cost"), 0, { vatMode: "plus", vatRateBasisPoints: 5000 }, 0.05, 0.02],
  ];
  for (const [cost, vatPaid, vat, total, inside] of cases) {
    assert.deepEqual(bill(cost, vatPaid, vat), { total, vat: inside }, JSON.stringify({ cost, vatPaid, vat }));
  }
});

test("a VAT choice always fits the terms", () => {
  assert.deepEqual(normaliseRebillVat("at_cost", included), plus, "a cost has no VAT inside it yet");
  assert.deepEqual(normaliseRebillVat("fixed", included), included);
  assert.deepEqual(normaliseRebillVat("fixed", { ...none, vatRateBasisPoints: 2000 }), none);
  for (const mode of ["none", "bundled"] as const) {
    assert.deepEqual(normaliseRebillVat(mode, plus), { vatMode: null, vatRateBasisPoints: null });
  }
});

test("a client who has paid in full owes nothing and leaves no margin that is HMRC's", () => {
  const ticket = { payments: [], taggedExpenses: [{ amount: 100, vatAmount: 0, vat: plus }] };
  const figures = (...taggedIncome: { amount: number; vatAmount: number | null }[]) => {
    const { fronted, expectedRecovery, expectedVat, received, notYetRecovered, margin } =
      rollUpClient({ ...ticket, taggedIncome });
    return [fronted, expectedRecovery, expectedVat, received, notYetRecovered, margin];
  };
  const first = { amount: 50, vatAmount: 8.33 };
  assert.deepEqual(figures(), [100, 120, 20, 0, 120, -100]);
  assert.deepEqual(figures(first), [100, 120, 20, 50, 70, -58.33]);
  assert.deepEqual(figures(first, { amount: 70, vatAmount: 11.67 }), [100, 120, 20, 120, 0, 0]);
});

test("recorded VAT moves no figure until a cost has a VAT choice", () => {
  const input = {
    payments: [{ ...payment(120, "at_cost"), vatPaid: 20 }],
    taggedExpenses: [{ amount: 60, vatAmount: 10 }],
    taggedIncome: [{ amount: 240, vatAmount: 40 }],
  };
  const before = rollUpClient(input);
  assert.deepEqual(
    [before.expectedRecovery, before.expectedVat, before.margin, before.hasVatChoice],
    [180, 0, 60, false],
  );
  const after = rollUpClient({ ...input, payments: [{ ...input.payments[0], vat: none }] });
  assert.deepEqual([after.expectedRecovery, after.margin, after.hasVatChoice], [180, 50, true]);
});

// ─── Credit notes ────────────────────────────────────────────────────────────

test("a credit note takes off its billed part, or what was not paid back if that is less", () => {
  const effect = (amount: number, billedCosts: number | null, ...paidBack: number[]) => {
    const { credited, refunded } = sumCredits([{
      amount, billedCosts, refunds: paidBack.map((paid, index) => ({ paymentId: String(index), date: "2026-12-01", amount: paid })),
    }]);
    return Math.round((credited - refunded) * 100) / 100;
  };
  assert.deepEqual([effect(24, 24), effect(24, 24, 10), effect(24, 24, 10, 14)], [24, 14, 0]);
  assert.deepEqual([effect(24, null), effect(24, 0), effect(24, 0, 24)], [0, 0, 0]);
  assert.deepEqual([effect(24, 10, 14), effect(24, 10, 14, 4), effect(24, 10, 24)], [10, 6, 0]);
  for (let round = 0; round < 2000; round += 1) {
    const pence = (most: number) => Math.floor(Math.random() * (most + 1));
    const amount = 1 + pence(5000);
    const billedPart = pence(amount);
    const first = pence(amount);
    const second = pence(amount - first);
    assert.equal(
      effect(amount / 100, billedPart / 100, first / 100, second / 100),
      Math.min(billedPart, amount - first - second) / 100,
      `${amount} ${billedPart} ${first} ${second}`,
    );
  }
});

test("a balance is never a negative amount due, and says what credit notes leave you owing", () => {
  const read = (expected: number, credited: number, refunded: number, received: number) => {
    const { outstanding, paidAhead, owedBack, overCredited } = clientBalance({ expected, credited, refunded, received });
    return [outstanding, paidAhead, owedBack, overCredited];
  };
  assert.deepEqual(read(180, 24, 0, 90), [66, 0, 0, 0]);
  assert.deepEqual(read(180, 24, 0, 156), [0, 0, 0, 0]);
  assert.deepEqual(read(180, 24, 0, 180), [0, 24, 24, 0]);
  assert.deepEqual(read(180, 24, 24, 180), [0, 0, 0, 0]);
  assert.deepEqual(read(180, 24, 0, 680), [0, 524, 24, 0], "the rest was paid for something else");
  assert.deepEqual(read(0, 24, 0, 0), [0, 24, 0, 24], "nobody is owed back what they never paid");
});

test("what you owe one client does not hide what another owes you", () => {
  const cost = { payments: [], taggedExpenses: [{ amount: 100 }] };
  const credits = [{ id: "c", number: "CN-1", invoiceNumber: "1", date: "2026-12-01", amount: 24, vat: 4, billedCosts: 24, refunds: [] }];
  const totals = sumRollups([
    rollUpClient({ ...cost, taggedIncome: [{ amount: 100 }], credits }),
    rollUpClient({ ...cost, taggedIncome: [] }),
  ]);
  assert.deepEqual([totals.notYetRecovered, totals.owedBack], [100, 24]);
});
