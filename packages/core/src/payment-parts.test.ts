import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type MatchedPart, NOWHERE, paymentParts, type PaymentPlace, samePlace, type WholePayment } from "./payment-parts";

const project = (projectId: string, costId: string | null = null): PaymentPlace => ({ ...NOWHERE, projectId, costId });
const client = (clientId: string): PaymentPlace => ({ ...NOWHERE, clientId });
const juno: WholePayment = { amount: 190000, fee: 0, vat: 31666, original: null, place: NOWHERE };
const menus: MatchedPart = { invoiceId: "1042", amount: 170000, vat: 28333, place: project("menus") };
const costs: MatchedPart = { invoiceId: "1043", amount: 20000, vat: 3333, place: client("juno") };
const brief = (payment: WholePayment, matches: MatchedPart[]) => paymentParts(payment, matches)
  .map(({ place, amount, vat }) => [place.projectId ?? place.clientId, amount, vat]);

describe("where each part of a payment counts", () => {
  it("puts each part where its invoice belongs, whatever the order and wherever the payment is", () => {
    const expected = [["menus", 170000, 28333], ["juno", 20000, 3333]];
    for (const place of [NOWHERE, project("menus"), client("juno"), project("other")]) {
      assert.deepEqual(brief({ ...juno, place }, [menus, costs]), expected);
      assert.deepEqual(brief({ ...juno, place }, [costs, menus]), expected);
    }
  });

  it("leaves the rest where the payment is", () => {
    assert.deepEqual(brief(juno, [menus]), [["menus", 170000, 28333], [null, 20000, 3333]]);
    assert.deepEqual(brief({ ...juno, place: client("juno") }, [menus]), [["menus", 170000, 28333], ["juno", 20000, 3333]]);
    assert.deepEqual(brief({ ...juno, place: project("menus") }, [menus]), [["menus", 190000, 31666]]);
    assert.deepEqual(brief(juno, [{ ...menus, place: null }]), [[null, 190000, 31666]], "on an invoice that belongs nowhere");
    assert.deepEqual(brief(juno, []), [[null, 190000, 31666]]);
  });

  it("divides a dollar payment without its fee, which goes with the rest or the largest part", () => {
    const wise = { amount: 191000, fee: 1000, vat: null, original: 240667, place: NOWHERE };
    assert.deepEqual(
      paymentParts(wise, [menus, costs]).map(({ place, amount, fee, original, own }) => [place.projectId ?? place.clientId, amount, fee, original, own]),
      [["menus", 171000, 1000, 215334, 0], ["juno", 20000, 0, 25333, 0]],
    );
    assert.deepEqual(
      paymentParts({ ...wise, place: client("juno") }, [menus]).map(({ place, amount, fee }) => [place.projectId ?? place.clientId, amount, fee]),
      [["menus", 170000, 0], ["juno", 21000, 1000]],
    );
    const signs = [{ ...menus, amount: 6000, vat: 0 }, { ...menus, invoiceId: "1044", amount: 6000, vat: 0 }];
    assert.deepEqual(
      paymentParts({ ...wise, amount: 23000 }, [{ ...costs, amount: 10000, vat: 0 }, ...signs]).map(({ amount, fee }) => [amount, fee]),
      [[13000, 1000], [10000, 0]], "the largest part, not the largest invoice",
    );
    const [whole] = paymentParts({ ...wise, place: project("menus") }, [menus]);
    assert.deepEqual([whole.amount, whole.fee, whole.original, whole.own], [191000, 1000, 240667, 21000]);
  });

  it("knows the VAT in a part from its invoice while nobody has checked the rest", () => {
    const unchecked = { ...juno, vat: null };
    assert.deepEqual(brief(unchecked, [menus]), [["menus", 170000, 28333], [null, 20000, null]]);
    assert.deepEqual(brief({ ...unchecked, place: project("menus") }, [menus]), [["menus", 190000, null]]);
  });

  it("knows what was paid back in each part", () => {
    const [back, rest] = paymentParts({ ...juno, amount: 15000, vat: 2500, place: project("menus", "refunds") }, [
      { invoiceId: "CN-1", amount: 10000, vat: 1667, place: null, isRefund: true },
      { invoiceId: "CN-2", amount: 5000, vat: 833, place: client("juno"), isRefund: true },
    ]);
    assert.deepEqual([back.place, back.amount, back.refunded], [project("menus", "refunds"), 10000, { amount: 10000, vat: 1667 }]);
    assert.deepEqual([rest.place, rest.amount, rest.refunded], [client("juno"), 5000, { amount: 5000, vat: 833 }]);
  });

  it("never loses or repeats a penny, whatever the split", () => {
    let seed = 7;
    const random = (most: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % (most + 1);
    };
    const places = [null, NOWHERE, project("a"), project("a", "x"), project("b"), client("c"), client("d")];
    for (let round = 0; round < 20000; round += 1) {
      const matches = Array.from({ length: random(4) }, (_, index): MatchedPart => {
        const amount = 1 + random(9999);
        return { invoiceId: String(index), amount, vat: random(amount), place: places[random(6)], isRefund: random(1) === 1 };
      });
      const payable = matches.reduce((sum, { amount }) => sum + amount, 0) + random(2) * random(5000) || 1;
      const fee = random(1) * random(300);
      const payment = {
        amount: payable + fee, fee, vat: random(4) === 0 ? null : random(payable),
        original: random(1) ? random(99999) : null, place: places[1 + random(5)]!,
      };
      const parts = paymentParts(payment, matches);
      const sum = (value: (part: (typeof parts)[number]) => number | null) => parts.reduce((total, part) => total + (value(part) ?? 0), 0);
      assert.equal(sum(({ amount }) => amount), payment.amount);
      assert.equal(sum((part) => part.fee), fee);
      if (payment.vat !== null) assert.equal(sum(({ vat }) => vat), payment.vat);
      assert.equal(sum(({ original }) => original), payment.original ?? 0);
      assert.ok(parts.every((part) => part.amount > 0 && (part.vat ?? 0) >= 0 && (part.vat ?? 0) <= part.amount - part.fee));
      assert.ok(parts.every((part) => part.refunded.amount <= part.amount - part.fee));
      assert.ok(payment.vat === null ? parts.some(({ vat }) => vat === null) : parts.every(({ vat }) => vat !== null));
      assert.ok(parts.every((part, index) => parts.every((other, at) => at === index || !samePlace(part.place, other.place))));
    }
  });
});
