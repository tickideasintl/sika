import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  exchangeRate,
  fitsDecimals,
  homeAmountFromRate,
  isOriginalCurrency,
  ORIGINAL_CURRENCIES,
  originalAmountText,
  originalCurrencyDecimals,
  SUPPORTED_CURRENCIES,
} from "./index";

describe("foreign payments", () => {
  it("knows each currency's decimals, whatever the runtime's own currency data says", () => {
    assert.deepEqual(
      ["USD", "HUF", "IDR", "JPY", "XOF", "KWD", "TND"].map(originalCurrencyDecimals),
      [2, 2, 2, 0, 0, 3, 3],
    );
    assert.equal(new Set(ORIGINAL_CURRENCIES).size, ORIGINAL_CURRENCIES.length);
    assert.ok(ORIGINAL_CURRENCIES.every((code) => /^[A-Z]{3}$/.test(code)));
    assert.ok(SUPPORTED_CURRENCIES.every(({ code }) => isOriginalCurrency(code)));
    assert.equal(isOriginalCurrency("ZZZ"), false);
    assert.equal(isOriginalCurrency("usd"), false);
  });

  it("checks decimal places without rounding", () => {
    assert.equal(fitsDecimals(1234, 0), true);
    assert.equal(fitsDecimals("1234.0", 0), true);
    assert.equal(fitsDecimals(1234.5, 0), false);
    assert.equal(fitsDecimals(1.234, 3), true);
    assert.equal(fitsDecimals(1.2345, 3), false);
    assert.equal(fitsDecimals(1e-7, 3), false);
    for (const value of ["", ".", "1,000", "-1", NaN]) assert.equal(fitsDecimals(value, 2), false);
  });

  it("writes stored amounts with the currency's own decimals", () => {
    assert.equal(originalAmountText("500.0000", "USD"), "500.00");
    assert.equal(originalAmountText("1235.0000", "JPY"), "1235");
    assert.equal(originalAmountText("1.2340", "KWD"), "1.234");
    assert.equal(originalAmountText(500.5, "USD"), "500.50");
  });

  it("works the rate out from the money that moved, leaving out the fee", () => {
    assert.equal(exchangeRate({ amount: "394.21", originalAmount: "500.0000" }), 0.78842);
    assert.equal(exchangeRate({ amount: "396.46", feeAmount: "2.14", originalAmount: "500.0000" }), 0.78864);
    assert.equal(exchangeRate({ amount: 371, originalAmount: 500 }), 0.742);
    assert.equal(exchangeRate({ amount: 10 }), null);
    assert.equal(exchangeRate({ amount: "", originalAmount: 500 }), null);
    assert.equal(exchangeRate({ amount: 10, originalAmount: 0 }), null);
    assert.equal(exchangeRate({ amount: 2, feeAmount: 2, originalAmount: 5 }), null);
  });

  it("fills the home amount from a rate, rounding once with halves away from zero", () => {
    const payment = { originalAmount: "500", rate: "1.2680", rateBase: "home" } as const;
    assert.equal(homeAmountFromRate(payment), 394.32);
    assert.equal(homeAmountFromRate({ ...payment, feeAmount: "2.14" }), 396.46);
    assert.equal(homeAmountFromRate({ originalAmount: 500, rate: "0.78864", rateBase: "original" }), 394.32);
    assert.equal(homeAmountFromRate({ originalAmount: 1, rate: "1.005", rateBase: "original" }), 1.01);
    assert.equal(homeAmountFromRate({ originalAmount: 1, rate: "1.00499", rateBase: "original" }), 1);
    assert.equal(homeAmountFromRate({ originalAmount: "1.234", rate: "2.5641", rateBase: "original" }), 3.16);
    assert.equal(homeAmountFromRate({ originalAmount: 100, rate: ".5", rateBase: "home" }), 200);
    for (const rate of ["", "0", "abc"]) assert.equal(homeAmountFromRate({ ...payment, rate }), null);
    assert.equal(homeAmountFromRate({ ...payment, originalAmount: "" }), null);
    assert.equal(homeAmountFromRate({ originalAmount: 0.01, rate: 1000, rateBase: "home" }), null);
  });
});
