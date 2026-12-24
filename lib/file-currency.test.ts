import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { checkCurrencies, currencyBesideAmount, currencyDeclared, currencyInHeading, isCurrency, readFileAmount } from "./file-currency";

describe("reading amounts from files", () => {
  it("reads every form that has one meaning", () => {
    const amounts: [string, number][] = [
      ["45.5", 45.5], ["1,234.56", 1234.56], ["1,234", 1234], ["1,00,000.50", 100000.5], ["1 234.56", 1234.56],
      ["1'234.56", 1234.56], [".5", 0.5], ["+7", 7], ["-£5.00", -5], ["£-5.00", -5], ["\u22125.00", -5],
      ["(45.00)", -45], ["12.50-", -12.5], ["12.50 DR", -12.5], ["12.50CR", 12.5], ["Rs.50", 50], ["500 EUR", 500],
    ];
    for (const [raw, value] of amounts) assert.equal(readFileAmount(raw).value, value, raw);
  });

  it("refuses forms with two meanings, or none", () => {
    for (const raw of ["-1.234,56", "12,50", "1.234", "1.234.567", "0,123", "5 000,00", "1,2345", "12.345", "1e5", "--5", "-5 CR", "USD.50", "-USD.50", "-", "", "abc"]) {
      assert.throws(() => readFileAmount(raw), /could not be read safely/, raw);
    }
  });

  it("allows for OFX and CAMT.053 fixing the point as the decimal mark", () => {
    assert.equal(readFileAmount("12.3400", { definedPoint: true }).value, 12.34);
    assert.equal(readFileAmount("1,234.56", { definedPoint: true }).value, 1234.56);
    for (const raw of ["1,234", "12,50"]) assert.throws(() => readFileAmount(raw, { definedPoint: true }), raw);
  });
});

describe("recognising currencies in files", () => {
  it("knows each supported currency by its code, name and symbol, and no other", () => {
    const symbols: Record<string, string> = {
      GBP: "£", USD: "US$", EUR: "€", NGN: "₦", KES: "KSh", ZAR: "R", CAD: "CA$", AUD: "A$", GHS: "GH₵", INR: "₹",
    };
    for (const home of SUPPORTED_CURRENCIES) {
      for (const { code, label } of SUPPORTED_CURRENCIES) {
        for (const text of [code, code.toLowerCase(), label, symbols[code]]) {
          assert.equal(isCurrency(text, home.code), code === home.code, `${text} in ${home.code}`);
        }
      }
    }
  });

  it("treats a bare dollar sign as ruling pounds out without saying which dollar", () => {
    assert.deepEqual(checkCurrencies(["$"], "GBP"), { foreign: "“$”", stated: false });
    assert.deepEqual(checkCurrencies(["$"], "CAD"), { foreign: null, stated: false });
    assert.deepEqual(checkCurrencies(["$", "USD"], "CAD"), { foreign: "USD", stated: false });
    assert.deepEqual(checkCurrencies(["€"], "GBP"), { foreign: "EUR", stated: false });
    assert.deepEqual(checkCurrencies(["", null], "GBP"), { foreign: null, stated: false });
  });

  it("finds a currency in a heading, a declaration or beside an amount, and not in ordinary words", () => {
    assert.deepEqual(["Amount (GBP)", "amount_usd", "Paid out £", "All amounts", "Value date"].map(currencyInHeading),
      ["GBP", "usd", "£", null, null]);
    assert.deepEqual([
      "Currency: USD", "Account currency US Dollar", "Currency: GBP (£)", "All amounts are shown in euros.",
      "Currency conversion fee: £2.00", "Amounts in euros are converted at our rate",
    ].map(currencyDeclared), ["USD", "US Dollar", "GBP", "euros", null, null]);
    assert.deepEqual(["$1,000.00", "(USD): 1,200.00", "1,200.00 USD", "£5", "5.00 CR", "28 October 2026"].map(currencyBesideAmount),
      ["$", "USD", "USD", "£", null, null]);
  });
});
