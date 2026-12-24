import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  invoicedParts,
  invoiceLeft,
  invoiceShares,
  matchPayments,
  settleVat,
  uninvoiced,
  vatAwaitingPayment,
  type VatBooks,
  vatCounted,
  type VatInvoice,
  type VatPayment,
  vatPieces,
  vatQuarter,
  vatQuarterEndsFrom,
  vatQuarters,
} from "./invoices";

const START = "2026-10-01";
const p = (pounds: number) => Math.round(pounds * 100);
const pay = (id: string, type: VatPayment["type"], amount: number, vat: number | null, date: string): VatPayment =>
  ({ id, type, amount: p(amount), vat: vat === null ? null : p(vat), date });
const inv = (
  id: string, direction: VatInvoice["direction"], amount: number, vat: number, vatDate: string,
  payments: [string, number][] = [], credits: string | null = null,
): VatInvoice => ({
  id, direction, credits, amount: p(amount), vat: p(vat), vatDate,
  payments: payments.map(([payment, part]) => ({ id: payment, amount: p(part) })),
});
const owed = (payments: VatPayment[], invoices: VatInvoice[], startDate = START) =>
  vatCounted({ payments, invoices }, "invoices", startDate);
const quarters = (payments: VatPayment[], invoices: VatInvoice[], today = "2027-01-20") =>
  vatQuarters(vatPieces({ payments, invoices }, "invoices"), { startDate: START, ends: 0, today })
    .map((quarter) => quarter.owed / 100);
const vatOf = (books: VatBooks, id: string) => books.payments.find((row) => row.id === id)!.vat;
const deposit = pay("d", "income", 5760, 960, "2026-11-12");

describe("when VAT counts", () => {
  it("counts an invoice and its deposit once", () => {
    const matched = inv("a", "sent", 14400, 2400, "2026-11-10", [["d", 5760]]);
    assert.equal(owed([deposit], []), p(960), "with no invoices the choice changes nothing");
    assert.equal(owed([deposit], [matched]), p(2400));
    assert.equal(owed([deposit], [{ ...matched, payments: [] }]), p(3360), "unmatched, which the screens warn about");
    assert.equal(vatCounted({ payments: [deposit], invoices: [matched] }, "payments", START), p(960));
  });

  it("splits a deposit in one quarter from its invoice in the next", () => {
    assert.deepEqual(quarters([deposit], [inv("a", "sent", 14400, 2400, "2027-01-08", [["d", 5760]])]), [960, 1440]);
  });

  it("does not move VAT an invoice already counted when the rest is paid", () => {
    const rest = pay("e", "income", 8640, 1440, "2027-02-02");
    const invoice = inv("a", "sent", 14400, 2400, "2026-11-10", [["d", 5760], ["e", 8640]]);
    assert.deepEqual(quarters([deposit, rest], [invoice], "2027-02-10"), [2400, 0]);
    assert.equal(invoiceLeft(invoice, [invoice]), 0);
  });

  it("counts a supplier invoice once it is held, and makes a deposit to them wait for it", () => {
    assert.equal(owed([], [inv("s", "received", 420, 70, "2026-12-14")]), p(-70));
    const early = pay("x", "expense", 210, 35, "2026-12-10");
    assert.deepEqual(quarters([early], [inv("s", "received", 420, 70, "2027-01-05", [["x", 210]])]), [0, -70]);
  });

  it("takes a credit note's VAT off once, with or without a refund", () => {
    const sent = inv("a", "sent", 14400, 2400, "2026-11-10", [["d", 5760]]);
    const credit = inv("c", "sent", 1440, 240, "2027-01-11", [], "a");
    assert.deepEqual(quarters([deposit], [sent, credit]), [2400, -240]);
    assert.equal(invoiceLeft(sent, [sent, credit]), p(7200));
    const full = pay("f", "income", 14400, 2400, "2026-12-01");
    const refund = pay("r", "expense", 1440, 240, "2027-01-15");
    const paid = inv("a", "sent", 14400, 2400, "2026-11-10", [["f", 14400]]);
    const refunded = inv("c", "sent", 1440, 240, "2027-01-15", [["r", 1440]], "a");
    assert.deepEqual(quarters([full, refund], [paid, refunded]), [2400, -240]);
    assert.equal(invoiceLeft(paid, [paid, refunded]), 0);
  });

  it("lets one payment cover two invoices, and counts what is left over as a payment", () => {
    const big = pay("b", "income", 3600, 600, "2026-12-20");
    const invoices = [
      inv("one", "sent", 1200, 200, "2026-10-05", [["b", 1200]]),
      inv("two", "sent", 1800, 300, "2026-11-05", [["b", 1800]]),
    ];
    assert.deepEqual(
      vatPieces({ payments: [big], invoices }, "invoices").map((piece) => [piece.date, piece.owed, piece.source]),
      [["2026-10-05", 20000, "invoice"], ["2026-11-05", 30000, "invoice"], ["2026-12-20", 10000, "payment"]],
    );
  });

  it("leaves an invoice from before the start, and its later payment, to the opening amount", () => {
    const late = pay("q", "income", 7440, 1240, "2026-10-15");
    assert.equal(owed([late], []), p(1240), "counted again without its invoice");
    assert.equal(owed([late], [inv("o", "sent", 7440, 1240, "2026-09-20", [["q", 7440]])]), 0);
    const early = pay("d0", "income", 600, 100, "2026-09-25");
    assert.equal(owed([early], [inv("a", "sent", 1200, 200, "2026-10-09", [["d0", 600]])]), p(100));
  });

  it("knows how much VAT is waiting for clients to pay", () => {
    const books = { payments: [deposit], invoices: [inv("a", "sent", 14400, 2400, "2026-11-10", [["d", 5760]])] };
    assert.equal(vatAwaitingPayment(books, START), p(1440));
    assert.equal(vatAwaitingPayment(books, "2026-12-01"), 0);
    books.invoices.push(inv("c", "sent", 1440, 240, "2026-12-11", [], "a"));
    assert.equal(vatAwaitingPayment(books, START), p(1200));
  });

  it("counts every invoice's VAT exactly once in random books, however the dates fall", () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const date = () => new Date(Date.UTC(2026, 9, 1 + random(180))).toISOString().slice(0, 10);
    for (let round = 0; round < 20_000; round += 1) {
      const payments: VatPayment[] = [];
      const invoices: VatInvoice[] = [];
      for (let n = 0; n < 3; n += 1) {
        const direction = random(2) ? "sent" as const : "received" as const;
        const amount = 100 + random(900_000);
        const own: VatInvoice["payments"] = [];
        let left = amount;
        for (let k = random(4); k > 0 && left > 0; k -= 1) {
          const part = 1 + random(left);
          left -= part;
          own.push({ id: `${n}-${k}`, amount: part });
          payments.push({
            id: `${n}-${k}`, type: direction === "sent" ? "income" : "expense", amount: part, vat: null, date: date(),
          });
        }
        invoices.push({
          id: `i${n}`, direction, credits: null, amount, vat: random(2) ? Math.round(amount / 6) : random(amount + 1),
          vatDate: date(), payments: own,
        });
      }
      const loose = random(2) ? random(5000) : 0;
      payments.push({ id: "z", type: "income", amount: 6 * loose + 1, vat: loose, date: date() });
      const books = { payments, invoices };
      const expected = loose + invoices.reduce((sum, row) => sum + (row.direction === "sent" ? row.vat : -row.vat), 0);
      assert.equal(vatCounted(books, "invoices", START), expected);
      assert.equal(vatCounted({ ...books, payments: settleVat(books, books) }, "invoices", START), expected);
    }
  });
});

describe("matching payments", () => {
  const base = { payments: [deposit], invoices: [inv("a", "sent", 14400, 2400, "2026-11-10")] };

  it("shares the VAT over uneven part payments to the penny", () => {
    const payments = ["a", "b", "c"].map((id, index) =>
      pay(id, "income", index === 2 ? 33.34 : 33.33, null, `2026-10-0${index + 1}`));
    const after = matchPayments({ payments, invoices: [inv("i", "sent", 100, 16.67, "2026-12-01")] }, "i", ["c", "a", "b"]);
    const shares = invoiceShares(after.invoices[0], new Map(payments.map((row) => [row.id, row])));
    assert.deepEqual(shares.map(({ vat }) => vat), [556, 555, 556]);
    assert.deepEqual(after.payments.map(({ vat }) => vat), [556, 555, 556]);
    assert.equal(vatCounted(after, "invoices", START), 1667);
  });

  it("stops at what is left of the invoice and of the payment", () => {
    const second = pay("e", "income", 10000, null, "2026-12-01");
    const after = matchPayments({ ...base, payments: [second, deposit] }, "a", ["d", "e"]);
    assert.deepEqual(after.invoices[0].payments, [{ id: "d", amount: p(5760) }, { id: "e", amount: p(8640) }]);
    assert.deepEqual(matchPayments(after, "a", ["d", "e"]).invoices, after.invoices, "nothing is matched twice");
    const other = { ...after, invoices: [...after.invoices, inv("b", "sent", 5000, 0, "2026-12-02")] };
    assert.deepEqual(matchPayments(other, "b", ["d", "e"]).invoices[1].payments, [{ id: "e", amount: p(1360) }]);
  });

  it("settles an unchecked payment only when invoices cover all of it", () => {
    const open = (amount: number) => ({ payments: [pay("u", "income", amount, null, "2026-12-22")], invoices: base.invoices });
    assert.equal(vatOf(matchPayments(open(2400), "a", ["u"]), "u"), p(400));
    const part = matchPayments(open(15000), "a", ["u"]);
    assert.equal(vatOf(part, "u"), null);
    assert.equal(vatCounted(part, "invoices", START), p(2400));
    assert.deepEqual(uninvoiced(part.payments[0], invoicedParts(part).get("u")), { amount: p(600), vat: null });
  });

  it("keeps the VAT recorded in the part that no invoice covers", () => {
    const books = {
      payments: [pay("b", "income", 3600, 600, "2026-12-20")],
      invoices: [inv("one", "sent", 1200, 200, "2026-10-05"), inv("zero", "sent", 2400, 0, "2026-10-06")],
    };
    const one = matchPayments(books, "one", ["b"]);
    assert.equal(vatOf(one, "b"), p(600));
    assert.equal(vatOf(matchPayments(one, "zero", ["b"]), "b"), p(200), "the invoices then say it all");
  });

  it("follows a change to an invoice without touching the rest of the payment", () => {
    const books = matchPayments({
      payments: [pay("b", "income", 3600, 600, "2026-12-20")],
      invoices: [inv("one", "sent", 1200, 200, "2026-10-05")],
    }, "one", ["b"]);
    const changed = { ...books, invoices: [{ ...books.invoices[0], vat: p(50) }] };
    assert.equal(settleVat(books, changed)[0].vat, p(450));
    assert.equal(settleVat(changed, { ...books, payments: settleVat(books, changed) })[0].vat, p(600));
  });
});

describe("VAT quarters", () => {
  it("end in the months you file, and are due a month and seven days later", () => {
    assert.deepEqual(vatQuarter("2026-12-24", 0), { start: "2026-10-01", end: "2026-12-31", due: "2027-02-07" });
    assert.deepEqual(vatQuarter("2026-12-24", 1), { start: "2026-11-01", end: "2027-01-31", due: "2027-03-07" });
    assert.deepEqual(vatQuarter("2026-12-24", 2), { start: "2026-12-01", end: "2027-02-28", due: "2027-04-07" });
    assert.deepEqual(["2026-07-01", "2026-08-15", "2026-09-01"].map(vatQuarterEndsFrom), [0, 1, 2]);
  });

  it("run from the start date to today, with later ones only when something counts in them", () => {
    const list = (vatDate: string, today: string, startDate = "2026-10-15") =>
      vatQuarters(vatPieces({ payments: [], invoices: [inv("a", "sent", 120, 20, vatDate)] }, "invoices"), { startDate, ends: 0, today })
        .map(({ start, end, owed: due }) => [start, end, due]);
    assert.deepEqual(list("2026-11-01", "2027-01-02"), [["2026-10-15", "2026-12-31", 2000], ["2027-01-01", "2027-03-31", 0]]);
    assert.deepEqual(list("2028-05-01", "2026-12-02"), [["2026-10-15", "2026-12-31", 0], ["2028-04-01", "2028-06-30", 2000]]);
    assert.deepEqual(list("2026-10-14", "2026-10-01"), [["2026-10-15", "2026-12-31", 0]], "before the start");
  });

  it("say where each figure comes from", () => {
    const payments = [deposit, pay("m", "income", 840, 140, "2026-12-10"), pay("c", "expense", 960, 160, "2026-12-03")];
    const invoices = [inv("a", "sent", 14400, 2400, "2026-11-20", [["d", 5760]]), inv("s", "received", 420, 70, "2026-12-14")];
    const [quarter] = vatQuarters(vatPieces({ payments, invoices }, "invoices"), { startDate: START, ends: 0, today: "2026-12-24" });
    assert.deepEqual(
      [quarter.salesInvoiced, quarter.salesPaid, quarter.costsInvoiced, quarter.costsPaid, quarter.owed].map((n) => n / 100),
      [1440, 1100, 70, 160, 2310],
    );
  });
});
