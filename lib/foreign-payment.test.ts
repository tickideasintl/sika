import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatMinorUnits } from "@sika/core/money";
import { formatStatementCurrency } from "./client-statement";
import { currencySymbol, formatExchangeRate, formatOriginalAmount } from "./foreign-payment";
import { scannedAmounts } from "./receipt-scan";
import { formatCurrency } from "./utils";

const plain = (text: string) => text.replace(/\u00a0/g, " ");

describe("showing payments in other currencies", () => {
  it("shows original amounts with their own symbol and decimals", () => {
    assert.equal(formatOriginalAmount(500, "USD"), "$500.00");
    assert.equal(formatOriginalAmount(1235, "JPY"), "JP¥1,235");
    assert.equal(plain(formatOriginalAmount(1.234, "KWD")), "KWD 1.234");
    assert.equal(formatOriginalAmount(20, "AUD"), "A$20.00");
    assert.equal(currencySymbol("GBP"), "£");
  });

  it("prints the rate the way a receipt does", () => {
    assert.equal(formatExchangeRate(0.78842, "USD", "GBP"), "£1 = $1.2684");
    assert.equal(formatExchangeRate(0.78864, "USD", "GBP"), "£1 = $1.2680");
    assert.equal(formatExchangeRate(0.00526, "JPY", "GBP"), "£1 = JP¥190.1141");
    assert.equal(plain(formatExchangeRate(1550, "USD", "NGN")), "$1 = NGN 1,550.0000");
  });

  it("shows a ledger amount the same way in every place", () => {
    for (const currency of ["GBP", "USD", "JPY", "KWD", "HUF"]) {
      const expected = formatMinorUnits(123_456, currency);
      assert.equal(formatCurrency(1234.56, currency), expected);
      assert.equal(formatStatementCurrency(1234.56, currency), plain(expected));
    }
    assert.equal(formatCurrency(1234.56, "JPY"), "JP¥1,234.56");
    assert.equal(formatCurrency(-0.5, "GBP"), "-£0.50");
  });

  it("puts a scanned total where its currency belongs", () => {
    const home = { original: null, unreadCurrency: null };
    assert.deepEqual(scannedAmounts({ amount: 12.5 }, "GBP"), { amount: "12.5", ...home });
    assert.deepEqual(scannedAmounts({ amount: 12.5, currency: null }, "GBP"), { amount: "12.5", ...home });
    assert.deepEqual(scannedAmounts({ amount: 12.5, currency: " gbp" }, "GBP"), { amount: "12.5", ...home });
    assert.deepEqual(scannedAmounts({ amount: 500, currency: "usd" }, "GBP"), {
      amount: "", original: { currency: "USD", amount: "500" }, unreadCurrency: null,
    });
    assert.deepEqual(scannedAmounts({ amount: 500, currency: "US$" }, "GBP"), {
      amount: "", original: null, unreadCurrency: "US$",
    });
  });
});
