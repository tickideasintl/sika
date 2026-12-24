import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitPayment, splitVat, STANDARD_VAT_BASIS_POINTS, vatOwed } from "./vat";

describe("VAT split", () => {
  it("adds VAT to a price quoted plus VAT", () => {
    assert.deepEqual(splitVat(1_200_000, "plus", STANDARD_VAT_BASIS_POINTS), { net: 1_200_000, vat: 240_000, gross: 1_440_000 });
    assert.deepEqual(splitVat(60_000, "plus", STANDARD_VAT_BASIS_POINTS), { net: 60_000, vat: 12_000, gross: 72_000 });
    assert.deepEqual(splitVat(10_000, "plus", 500), { net: 10_000, vat: 500, gross: 10_500 });
  });

  it("takes VAT out of a price quoted including VAT", () => {
    assert.deepEqual(splitVat(42_000, "included", STANDARD_VAT_BASIS_POINTS), { net: 35_000, vat: 7_000, gross: 42_000 });
    assert.deepEqual(splitVat(2_400, "included", STANDARD_VAT_BASIS_POINTS), { net: 2_000, vat: 400, gross: 2_400 });
    assert.deepEqual(splitVat(10_500, "included", 500), { net: 10_000, vat: 500, gross: 10_500 });
  });

  it("leaves zero-rated and no-VAT prices whole", () => {
    const whole = { net: 70_000, vat: 0, gross: 70_000 };
    assert.deepEqual(splitVat(70_000, "plus", 0), whole);
    assert.deepEqual(splitVat(70_000, "included", 0), whole);
    assert.deepEqual(splitVat(70_000, "none", STANDARD_VAT_BASIS_POINTS), whole);
  });

  it("rounds once, with halves going up, and always adds back to the whole", () => {
    assert.equal(splitVat(3, "included", STANDARD_VAT_BASIS_POINTS).vat, 1, "0.5p");
    assert.equal(splitVat(2, "included", STANDARD_VAT_BASIS_POINTS).vat, 0, "0.33p");
    assert.equal(splitVat(10, "plus", 500).vat, 1, "0.5p");
    assert.equal(splitVat(9, "plus", 500).vat, 0, "0.45p");
    for (let typed = 0; typed < 2_000; typed += 1) {
      for (const mode of ["plus", "included"] as const) {
        const { net, vat, gross } = splitVat(typed, mode, STANDARD_VAT_BASIS_POINTS);
        assert.equal(net + vat, gross);
      }
    }
  });

  it("stays exact for the largest amounts and refuses broken ones", () => {
    assert.equal(splitVat(99_999_999_999_999, "included", STANDARD_VAT_BASIS_POINTS).vat, 16_666_666_666_667);
    assert.throws(() => splitVat(-1, "plus", STANDARD_VAT_BASIS_POINTS), RangeError);
    assert.throws(() => splitVat(1.5, "plus", STANDARD_VAT_BASIS_POINTS), RangeError);
    assert.throws(() => splitVat(100, "plus", -1), RangeError);
  });
});

describe("a payment without its VAT", () => {
  it("takes off the VAT recorded, and nothing when nobody has checked", () => {
    assert.deepEqual(splitPayment("5760.00", "960.00"), { net: 480_000, vat: 96_000, gross: 576_000 });
    assert.deepEqual(splitPayment(1504, 1284), { net: 22_000, vat: 128_400, gross: 150_400 });
    for (const none of [null, undefined, "0.00", 0]) {
      assert.deepEqual(splitPayment("5760.00", none), { net: 576_000, vat: 0, gross: 576_000 });
    }
  });

  it("comes to nothing when all of it is VAT", () => {
    assert.equal(splitPayment("1240.00", "1240.00").net, 0);
  });
});

describe("what is owed to HMRC", () => {
  const settled = { opening: 0, collected: 0, reclaimed: 0, paidToHmrc: 0, receivedFromHmrc: 0 };

  it("matches the approved mockup", () => {
    assert.equal(vatOwed({ opening: 124_000, collected: 197_600, reclaimed: 137_760, paidToHmrc: 124_000, receivedFromHmrc: 0 }), 59_840);
  });

  it("goes below zero when HMRC owes the business, until HMRC pays", () => {
    assert.equal(vatOwed({ ...settled, collected: 10_000, reclaimed: 40_000 }), -30_000);
    assert.equal(vatOwed({ ...settled, collected: 10_000, reclaimed: 40_000, receivedFromHmrc: 30_000 }), 0);
    assert.equal(vatOwed({ ...settled, opening: -5_000, receivedFromHmrc: 5_000 }), 0);
  });
});
