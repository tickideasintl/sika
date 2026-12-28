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

const capitalOnTap = `Statement Summary
04 September 2026 - 03 October 2026
EXAMPLE TRADING LTD
Capital on Tap Points Accrued
This month: 640 points
Points balance: 1200 points
Selected Repayment Option
Minimum
(See Repayment Options)
Repayment Details
Minimum Amount Due: £151.95
Due Date
09 October 2026
Opening Balance
£1,200.50
Spending Activity
+£724.00
Card Spend: £640.25
Transfers & ATMs: £50.00
Interest: £21.75
Other Charges (Fee): £12.00
Repayment Activity
-£405.00
Direct Debit: -£100.00
Debit Card: £0.00
Instant Bank Transfer: £0.00
Manual Bank Transfer: -£300.00
Smart Repay: £0.00
Point Redemption: -£5.00
Savings to Credit Transfer: £0.00
Adjustments: £0.00
Other Repayment: £0.00
Closing Balance
£1,519.50
Rewards Plan
Free
Annual Fee
£0.00
Plan Starts
05/09/2026
Payment Date
04/09/2026
Account Statement
Authorised Date Cleared Date Type Card Description Amount (£) Balance (£)
- 04/09/2026 - - Opening Balance - 1200.50
03/09/2026 04/09/2026 Card Example Shop - London 400.25 1600.75
- 10/09/2026 DD - Direct Debit -100.00 1500.75
- 03/10/2026 Interest - Interest Charge (04/09/2026 - 03/10/2026) 21.75 ...
- 03/10/2026 - - Closing Balance - 1519.50
Monthly interest on card purchase balances was 3.74% and monthly interest on ATM withdrawal and cash transfer balances was 3.74%.
Expense Statement for First Person
Authorised Date Cleared Date Type Description Amount(£)
03/09/2026 04/09/2026 Card Example Shop - London 400.25
TOTAL SPEND 400.25(c) Copyright 2026.
Expense Statement for Second Person
TOTAL SPEND 240.00(c) Copyright 2026.`;

describe("Capital on Tap account summary", () => {
  it("uses account activity across both cardholders and separates repayments from points", () => {
    const { fields, aprs } = parseDebtStatement(capitalOnTap);
    assert.deepEqual(fields, {
      periodStart: "2026-09-04", periodEnd: "2026-10-03", dueDate: "2026-10-09",
      openingBalance: 1200.5, closingBalance: 1519.5, minimumPayment: 151.95,
      newSpending: 690.25, interestCharged: 21.75, feesCharged: 12, payments: 400, credits: 5,
    });
    assert.deepEqual(aprs, []);
    assertBalances(fields);
  });

  function assertBalances(fields: ReturnType<typeof parseDebtStatement>["fields"]) {
    assert.equal(getImportedStatementReconciliation({
      openingBalance: fields.openingBalance!, closingBalance: fields.closingBalance!,
      newSpending: fields.newSpending, feesCharged: fields.feesCharged!,
      interestCharged: fields.interestCharged!, paymentsInPeriod: 0,
    }, fields)?.residual, 0);
  }

  it("keeps zero payments separate from a points credit", () => {
    const { fields } = parseDebtStatement(capitalOnTap
      .replace("-£100.00", "£0.00").replace("-£300.00", "£0.00")
      .replace("-£405.00", "-£5.00").replace("£1,519.50", "£1,919.50"));
    assert.equal(fields.payments, 0);
    assert.equal(fields.credits, 5);
    assertBalances(fields);
  });

  it("includes every payment method once", () => {
    const { fields } = parseDebtStatement(capitalOnTap
      .replace(/(Debit Card|Instant Bank Transfer|Smart Repay|Savings to Credit Transfer|Other Repayment): £0.00/g, "$1: -£1.11")
      .replace("-£405.00", "-£410.55").replace("£1,519.50", "£1,513.95"));
    assert.equal(fields.payments, 405.55);
    assert.equal(fields.credits, 5);
    assertBalances(fields);
  });

  it("treats credit adjustments as credits and debit adjustments as charges", () => {
    for (const [adjustment, activity, closing, fees, credits] of [
      ["-£3.10", "-£408.10", "£1,516.40", 12, 8.1],
      ["+£3.10", "-£401.90", "£1,522.60", 15.1, 5],
    ] as const) {
      const { fields } = parseDebtStatement(capitalOnTap
        .replace("Adjustments: £0.00", `Adjustments: ${adjustment}`)
        .replace("-£405.00", activity).replace("£1,519.50", closing));
      assert.equal(fields.payments, 400);
      assert.equal(fields.feesCharged, fees);
      assert.equal(fields.credits, credits);
      assertBalances(fields);
    }
  });

  it("never fills gaps from plan details, cardholder totals or monthly rates", () => {
    const result = parseDebtStatement(capitalOnTap
      .replace("Due Date\n09 October 2026", "")
      .replace("Other Charges (Fee): £12.00", "")
      .replace("Card Spend: £640.25", "")
      .concat("\nPurchases 3.74% monthly"));
    assert.equal(result.fields.dueDate, undefined);
    assert.equal(result.fields.feesCharged, undefined);
    assert.equal(result.fields.newSpending, undefined);
    assert.deepEqual(result.aprs, []);
  });

  it("leaves an affected total unread if a label or amount contains an unmapped glyph", () => {
    for (const [text, field] of [
      ["Card Spend", "newSpending"], ["£50.00", "newSpending"],
      ["Direct Debit", "payments"], ["300.00", "payments"],
      ["Point Redemption", "credits"], ["£12.00", "feesCharged"],
      ["£1,519.50", "closingBalance"], ["09 October", "dueDate"],
      ["03 October", "periodEnd"],
    ] as const) {
      for (const damaged of [`\0${text}`, `${text}\0`, `${text.slice(0, 2)}\0${text.slice(2)}`]) {
        const { fields } = parseDebtStatement(capitalOnTap.replace(text, damaged));
        assert.equal(fields[field], undefined, damaged);
        assert.equal(fields.openingBalance, 1200.5);
      }
    }
  });
});

it("nets returned debits against payments without turning a net return into a payment", () => {
  const returned = capitalOnTap.replace("-£100.00", "£100.00");
  assert.equal(parseDebtStatement(returned).fields.payments, 200);
  const { fields } = parseDebtStatement(returned.replace("-£300.00", "£0.00"));
  assert.equal(fields.payments, undefined);
  assert.equal(fields.credits, 5);
});

it("does not count a points clawback as a credit", () => {
  const { fields } = parseDebtStatement(capitalOnTap.replace("-£5.00", "£5.00"));
  assert.equal(fields.credits, undefined);
  assert.equal(fields.payments, 400);
});

it("flags incomplete account repayments for review and keeps the readable component", () => {
  for (const [label, field, other, amount] of [
    ["Direct Debit", "payments", "credits", 5],
    ["Point Redemption", "credits", "payments", 400],
  ] as const) {
    const preview = parseDebtStatement(capitalOnTap.replace(label, label + "\0"));
    assert.equal(preview.incompleteRepayments, true);
    assert.ok(preview.missing.includes(field));
    assert.equal(preview.fields[other], amount);
  }
  assert.equal(parseDebtStatement(capitalOnTap).incompleteRepayments, false);
  assert.equal(parseDebtStatement("Payment received: £400.00").incompleteRepayments, false);
});
