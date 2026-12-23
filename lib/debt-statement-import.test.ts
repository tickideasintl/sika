import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDebtStatement } from "@/lib/debt-statement-import";
import { getImportedStatementReconciliation } from "@/lib/debt-interest";
import { debtStatementCreateSchema } from "@/lib/db/validation";

describe("debt statement import", () => {
  it("reads a Barclaycard Commercial summary without treating estimated interest as charged", () => {
    const result = parseDebtStatement(`
      Barclaycard Commercial
      SUMMARY FOR [COMPANY]
      Statement date: 28 October 2026
      Company account number: [MASKED]
      Monthly spend limit: £11,100.00
      Date of previous statement: 28 September 2026
      Previous balance: £10,190.10
      Payment received: £10,601.90 CR
      Total of charges and adjustments: £0.00
      Total of new spending: £7,877.99
      New balance: £7,466.19
      Minimum payment: £74.66
      Payment due by: 23 November 2026
      Available to spend: £3,633.81
      Interest information
      Total of next months estimated interest : £237.55
      Balance Value Monthly Rate Estimated Interest* Expiry Date
      PURCHASE 7,466.19 2.274% 237.55
      CASH 0.00 2.713% 0.00
      Statement date: 28 October 2026
      Balance Value Monthly Rate Estimated Interest* Expiry Date
      PURCHASE 7,466.19 2.274% 237.55
      CASH 0.00 2.713% 0.00
      Payments, charges and adjustments
      Total of payment, charges and adjustments £411.80 CR
    `);
    assert.equal(result.confidence, "high");
    assert.deepEqual(result.fields, {
      statementDate: "2026-10-28", periodStart: "2026-09-29", periodEnd: "2026-10-28",
      dueDate: "2026-11-23", monthlySpendLimit: 11100, openingBalance: 10190.1,
      closingBalance: 7466.19, payments: 10601.9, newSpending: 7877.99,
      feesCharged: 0, minimumPayment: 74.66,
    });
    assert.deepEqual(result.interestBreakdown, []);
    assert.deepEqual(result.aprs, []);
    assert.deepEqual(result.interestForecast, [
      { type: "purchases", balance: 7466.19, monthlyRate: 2.274, annualRate: 30.97, estimatedInterest: 237.55 },
      { type: "cash_advance", balance: 0, monthlyRate: 2.713, annualRate: 37.88, estimatedInterest: 0 },
    ]);
  });

  it("imports the posted finance charge separately from new spending and fees on a Commercial statement", () => {
    const result = parseDebtStatement(`
      Barclaycard Commercial
      SUMMARY FOR [COMPANY]
      Statement date: 28 August 2026
      Monthly spend limit: £11,100.00
      Date of previous statement: 28 July 2026
      Previous balance: £9,238.08
      Payment received: £9,887.22 CR
      Total of charges and adjustments: £249.76
      Total of new spending: £6,663.01
      New balance: £6,263.63
      Minimum payment: £309.90
      Payment due by: 22 September 2026
      Interest information
      Total of next months estimated interest : £175.89
      Balance Value Monthly Rate Estimated Interest* Expiry Date
      PURCHASE 6,263.63 2.274% 175.89
      CASH 0.00 2.713% 0.00
      Payments, charges and adjustments
      16 Aug 2026 PAYMENT RECEIVED [MASKED] 3,000.00 CR
      26 Aug 2026 PAYMENT RECEIVED [MASKED] 3,000.00 CR
      28 Aug 2026 PAYMENT RECEIVED [MASKED] 3,500.00 CR
      28 Aug 2026 PURCHASE *FINANCE CHARGE* 249.76
      Total of payment, charges and adjustments £399.38 CR
    `);
    const { fields } = result;
    assert.deepEqual(fields, {
      statementDate: "2026-08-28", periodStart: "2026-07-29", periodEnd: "2026-08-28",
      dueDate: "2026-09-22", monthlySpendLimit: 11100, openingBalance: 9238.08,
      closingBalance: 6263.63, payments: 9887.22, newSpending: 6663.01,
      interestCharged: 249.76, feesCharged: 0, minimumPayment: 309.9,
    });
    assert.equal(result.interestForecast[0]?.estimatedInterest, 175.89);
    assert.equal(getImportedStatementReconciliation({
      openingBalance: fields.openingBalance!, closingBalance: fields.closingBalance!,
      newSpending: fields.newSpending, feesCharged: fields.feesCharged!,
      interestCharged: fields.interestCharged!, paymentsInPeriod: 0,
    }, fields)?.residual, 0);
  });

  it("sums dated interest debits only when interest is not already itemised", () => {
    const transactions = `
      28 Aug 2026 PURCHASE *FINANCE CHARGE* 10.25
      28 Aug 2026 CASH *FINANCE CHARGE* 2.12 DR
      28 Aug 2026 INTEREST CHARGED £1.01
      28 Aug 2026 INTEREST CHARGED £5.00 CR
      28 Aug 2026 PURCHASE INTEREST BOOKSHOP 25.00
      Total of charges and adjustments: £14.38 DR
    `;
    const { fields } = parseDebtStatement(transactions);
    assert.equal(fields.interestCharged, 13.38);
    assert.equal(fields.feesCharged, 1);
    assert.equal(parseDebtStatement(`Interest charged: £13.38\n${transactions}`).fields.interestCharged, 13.38);
    const split = parseDebtStatement(`Purchases | 25% | £500.00 | £13.38\n${transactions}`);
    assert.equal(split.fields.interestCharged, undefined);
    assert.equal(split.fields.feesCharged, 1);
  });

  it("reconciles a Commercial summary with a debit or credit adjustment", () => {
    for (const [adjustment, closingBalance, fees, credits] of [
      ["£10.00 DR", 910, 10, undefined],
      ["£10.00 CR", 890, undefined, 10],
    ] as const) {
      const { fields } = parseDebtStatement(`
        Barclaycard Commercial
        Previous balance: £1,000.00
        Payment received: £100.00 CR
        Total of charges and adjustments: ${adjustment}
        New balance: £${closingBalance}.00
      `);
      assert.equal(fields.feesCharged, fees);
      assert.equal(fields.credits, credits);
      assert.equal(getImportedStatementReconciliation({
        openingBalance: fields.openingBalance!, closingBalance: fields.closingBalance!,
        feesCharged: fields.feesCharged ?? 0, interestCharged: 0, paymentsInPeriod: 0,
      }, fields)?.residual, 0);
    }
  });

  it("counts only the part of a debit adjustment not already reported as interest", () => {
    const { fields } = parseDebtStatement(`
      Barclaycard Commercial
      Previous balance: £1,000.00
      Payment received: £100.00 CR
      Total of charges and adjustments: £12.37 DR
      Interest charged: £10.25
      New balance: £912.37
    `);
    assert.equal(fields.feesCharged, 2.12);
    assert.equal(getImportedStatementReconciliation({
      openingBalance: fields.openingBalance!, closingBalance: fields.closingBalance!,
      feesCharged: fields.feesCharged!, interestCharged: fields.interestCharged!, paymentsInPeriod: 0,
    }, fields)?.residual, 0);

    const split = parseDebtStatement(`
      Total of charges and adjustments: £12.37 DR
      Purchases | 25% | £500.00 | £10.25
    `);
    assert.equal(split.fields.feesCharged, 2.12);
  });

  it("recovers credits that offset posted finance charges in the adjustment total", () => {
    for (const [adjustment, closingBalance, credits] of [
      ["£50.00 DR", 950, 199.76],
      ["£10.00 CR", 890, 259.76],
    ] as const) {
      const { fields } = parseDebtStatement(`
        Barclaycard Commercial
        Previous balance: £1,000.00
        Payment received: £100.00 CR
        Total of charges and adjustments: ${adjustment}
        28 Aug 2026 PURCHASE *FINANCE CHARGE* 249.76
        New balance: £${closingBalance}.00
      `);
      assert.equal(fields.interestCharged, 249.76);
      assert.equal(fields.feesCharged ?? 0, 0);
      assert.equal(fields.credits, credits);
      assert.equal(getImportedStatementReconciliation({
        openingBalance: fields.openingBalance!, closingBalance: fields.closingBalance!,
        feesCharged: fields.feesCharged ?? 0, interestCharged: fields.interestCharged!, paymentsInPeriod: 0,
      }, fields)?.residual, 0);
    }
  });

  it("does not count adjustment totals again when fees or credits are itemised", () => {
    const debit = parseDebtStatement("Fees charged: £10.00\nTotal of charges and adjustments: £10.00 DR");
    const credit = parseDebtStatement("Payments and credits: £110.00\nTotal of charges and adjustments: £10.00 CR");
    const itemisedCredit = parseDebtStatement("Credits: £10.00\nInterest charged: £20.00\nTotal of charges and adjustments: £10.00 DR");
    assert.equal(debit.fields.feesCharged, 10);
    assert.equal(credit.fields.credits, undefined);
    assert.equal(itemisedCredit.fields.credits, 10);
  });

  it("reads a Barclaycard-style summary and multi-rate breakdown", () => {
    const result = parseDebtStatement(`
      Barclaycard — Your credit card statement
      4 Jul – 3 Aug 2026
      Date of this statement: 3 August 2026
      Your account at a glance
      Previous balance £1,200.00
      Payments and other credits £400.00 CR
      New spending £610.00
      Interest charged £20.00
      Fees charged £0.00
      New balance £1,430.00
      Minimum payment due £35.43
      Payment due date: 28/08/2026
      Credit limit £5,000.00
      Interest charged | APR | Balance subject to interest
      Purchases | £20.00 | 24.90% | £850.00
      Balance transfers | £0.00 | 0.00% | £400.00
    `);
    assert.equal(result.confidence, "high");
    assert.deepEqual(result.fields, {
      periodStart: "2026-07-04", periodEnd: "2026-08-03", statementDate: "2026-08-03",
      dueDate: "2026-08-28", openingBalance: 1200, closingBalance: 1430,
      paymentsAndCredits: 400, newSpending: 610, interestCharged: 20, feesCharged: 0,
      minimumPayment: 35.43, creditLimit: 5000,
    });
    assert.deepEqual(result.aprs, [24.9, 0]);
    assert.deepEqual(result.interestBreakdown, [
      { type: "purchases", apr: 24.9, balanceSubjectToInterest: 850, interestCharged: 20 },
      { type: "balance_transfer", apr: 0, balanceSubjectToInterest: 400, interestCharged: 0 },
    ]);
    assert.ok(debtStatementCreateSchema.safeParse({
      ...result.fields,
      interestBreakdown: result.interestBreakdown,
    }).success);
  });

  it("reads a Barclays-style loan with a year rollover and standalone APR", () => {
    const result = parseDebtStatement(`
      Barclays Personal Loan
      Statement period: 18 Dec to 17 Jan 2026
      Statement date 17.01.26
      Payment due 01-Feb-2026
      Opening balance
      GBP 9,800.00
      Closing balance GBP 9,560.00
      Capital repaid £240.00
      Interest paid £61.38
      Repayments received (£301.38)
      Annual percentage rate 7.9%
    `);
    assert.equal(result.fields.periodStart, "2025-12-18");
    assert.equal(result.fields.periodEnd, "2026-01-17");
    assert.equal(result.fields.statementDate, "2026-01-17");
    assert.equal(result.fields.dueDate, "2026-02-01");
    assert.equal(result.fields.openingBalance, 9800);
    assert.equal(result.fields.closingBalance, 9560);
    assert.equal(result.fields.principalPaid, 240);
    assert.equal(result.fields.interestPaid, 61.38);
    assert.equal(result.fields.payments, 301.38);
    assert.deepEqual(result.aprs, [7.9]);
    assert.deepEqual(result.interestBreakdown, []);
    assert.ok(result.missing.includes("interestCharged"));
  });

  it("does not use an APR row's balance as the spending total", () => {
    const aprRow = "Purchases £850.00 24.90% £20.00";
    assert.equal(parseDebtStatement(aprRow).fields.newSpending, undefined);
    assert.equal(parseDebtStatement(`${aprRow}\nTotal spending £610.00`).fields.newSpending, 610);
  });

  it("flags parenthesized and CR interest credits instead of importing them as charges", () => {
    const result = parseDebtStatement(`
      APR | Balance subject to interest | Interest charged
      Purchases | 24.90% | £850.00 | (£20.00)
      Balance transfers | 7.90% | £300.00 | £8.00 CR
      Cash advances | 29.90% | £100.00 | £5.00
    `);
    assert.deepEqual(result.interestCredits, [-20, -8]);
    assert.deepEqual(result.interestBreakdown, [
      { type: "cash_advance", apr: 29.9, balanceSubjectToInterest: 100, interestCharged: 5 },
    ]);
  });

  it("assigns a minus before an APR amount to the credit, not the preceding balance", () => {
    const result = parseDebtStatement("Purchases 24.90% £850.00 -£5.00");
    assert.deepEqual(result.interestCredits, [-5]);
    assert.deepEqual(result.interestBreakdown, []);
  });

  it("keeps an attached trailing minus on the interest amount before the balance", () => {
    const result = parseDebtStatement(`
      APR | Interest charged | Balance subject to interest
      Purchases 24.90% £5.00- £160.00
    `);
    assert.deepEqual(result.interestCredits, [-5]);
    assert.deepEqual(result.interestBreakdown, []);
  });

  it("reads a spending total with a percentage annotation without accepting APR rows", () => {
    assert.equal(parseDebtStatement("Total spending: £610.00 (100%)").fields.newSpending, 610);
    assert.equal(parseDebtStatement("Purchases £850.00 £20.00 (24.90%)").fields.newSpending, undefined);
  });

  it("reads a CSV summary record without treating a credit balance as debt", () => {
    const header = "period_start,period_end,statement_date,opening_balance,new_balance,payments_received,other_credits,interest_charged";
    const row = '01/08/2026,31/08/2026,2026-09-01,"£1,234.56",£21.00 CR,-1200.00,55.56,0.00';
    const result = parseDebtStatement(`${header}\n${row}`);
    assert.deepEqual(result.fields, {
      periodStart: "2026-08-01", periodEnd: "2026-08-31", statementDate: "2026-09-01",
      openingBalance: 1234.56, closingBalance: -21, payments: 1200, credits: 55.56, interestCharged: 0,
    });
    assert.equal(result.multiplePeriods, false);
    assert.equal(parseDebtStatement(`${header}\n${row}\n${row}`).multiplePeriods, true);
  });

  it("reports missing fields instead of guessing from line items", () => {
    const result = parseDebtStatement(`
      Field,Value
      "Statement date","31/02/2026"
      "Balance carried forward","£0.00"
      28/02/2026,SHOP,£8.00
      Estimate of interest next month £14.60
    `);
    assert.equal(result.confidence, "partial");
    assert.deepEqual(result.fields, { closingBalance: 0 });
    assert.ok(result.missing.includes("statementDate"));
    assert.ok(result.missing.includes("interestCharged"));
  });
});
