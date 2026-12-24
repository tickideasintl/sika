import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { users, workspaces } from "@/db/schema";
import { getAnalytics } from "./analytics";
import * as statementsService from "./debt-statements";
import * as debtsService from "./debts-credits";
import * as calendarService from "./financial-calendar";
import * as accountsService from "./financial-accounts";
import { addUtcDays, completedMonths, formatUtcDate } from "./helpers";
import * as transactionsService from "./transactions";
import { createWorkspaceExport } from "./workspace-export";

const june = { startDate: "2026-06-01", endDate: "2026-06-30" };
const today = formatUtcDate(new Date());
const monthStart = (monthsAgo: number) => completedMonths(today, monthsAgo).startDate;

interface Books {
  workspaceId: string;
  bankId: string;
  cardId: string;
  debtId: string;
}

async function withBooks(run: (books: Books) => Promise<void>) {
  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    name: "Debt payments test user",
    email: `debt-payments-${userId.slice(0, 8)}@example.com`,
  });
  await db.insert(workspaces).values({
    id: workspaceId,
    userId,
    name: "Personal",
    type: "personal",
    currency: "GBP",
    isDefault: true,
  });
  try {
    const bank = await accountsService.create(workspaceId, {
      name: "Bank",
      accountClass: "asset",
      accountType: "checking",
      currency: "GBP",
      openingBalance: 3000,
      openingDate: "2026-01-01",
    });
    const card = await accountsService.create(workspaceId, {
      name: "Card",
      accountClass: "liability",
      accountType: "credit_card",
      currency: "GBP",
      openingBalance: 1000,
      openingDate: "2026-01-01",
    });
    const debt = await debtsService.create(workspaceId, {
      name: "Card",
      debtType: "credit_card",
      currentBalance: 1000,
      minimumPayment: 50,
      paymentDayOfMonth: 20,
      financialAccountId: card.id,
    });
    await run({ workspaceId, bankId: bank.id, cardId: card.id, debtId: debt.id });
  } finally {
    await db.delete(users).where(eq(users.id, userId));
  }
}

const row = (type: "income" | "expense", amount: number, category: string, date: string) => ({
  lineNumber: 1,
  type,
  amount,
  category,
  date,
  payee: category,
  notes: null,
  tags: [],
  externalId: `${category}-${date}`,
});

const juneStatement = {
  periodStart: "2026-06-01",
  periodEnd: "2026-06-30",
  statementDate: "2026-06-30",
  openingBalance: 1000,
  closingBalance: 800,
  interestCharged: 0,
  feesCharged: 0,
  newSpending: 0,
  paymentEvidence: { amount: 200, credits: 0, interestAdjustment: 0 },
  recordStatementPayment: true,
};

const mark = ({ workspaceId, debtId }: Books, paymentsInTransactions: boolean) =>
  debtsService.update(workspaceId, debtId, { paymentsInTransactions });

/** Every June figure a debt payment can reach. */
async function figures(workspaceId: string) {
  const result = await getAnalytics(workspaceId, "custom", june);
  const sum = (rows: { expenses: number }[]) => rows.reduce((total, day) => total + day.expenses, 0);
  return {
    expenses: result.totalExpenses,
    net: result.netBalance,
    safeToSpend: result.safeToSpend,
    available: result.safeToSpendBreakdown.available,
    byCategory: result.expensesByCategoryArray.reduce((total, { value }) => total + value, 0),
    daily: sum(result.dailyTrends),
    monthly: sum(result.monthlyTrends),
  };
}

const expected = (expenses: number) => ({
  expenses,
  net: 2000 - expenses,
  safeToSpend: 2000 - expenses,
  available: 2000 - expenses,
  byCategory: expenses,
  daily: expenses,
  monthly: expenses,
});

const cases: { name: string; record: (books: Books) => Promise<unknown> }[] = [
  {
    name: "a bank import and a payment logged on the debt",
    record: async ({ workspaceId, bankId, debtId }) => {
      await transactionsService.importRows(workspaceId, bankId, [
        row("expense", 200, "Card payment", "2026-06-15"),
      ]);
      await statementsService.createPayment(workspaceId, debtId, {
        amount: 200,
        paidAt: "2026-06-15",
      });
    },
  },
  {
    name: "a bank import and a card statement imported with its default options",
    record: async ({ workspaceId, bankId, debtId }) => {
      await transactionsService.importRows(workspaceId, bankId, [
        row("expense", 200, "Card payment", "2026-06-15"),
      ]);
      await statementsService.createStatement(workspaceId, debtId, juneStatement);
    },
  },
  {
    name: "an imported card purchase and the payment that settles it",
    record: async ({ workspaceId, cardId, debtId }) => {
      await transactionsService.importRows(workspaceId, cardId, [
        row("expense", 200, "Groceries", "2026-06-10"),
      ]);
      await statementsService.createPayment(workspaceId, debtId, {
        amount: 200,
        paidAt: "2026-06-25",
      });
    },
  },
];

describe(
  "debt payments already in transactions",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    for (const { name, record } of cases) {
      it(`counts ${name} as one, when the user says so`, async () => {
        await withBooks(async (books) => {
          await transactionsService.importRows(books.workspaceId, books.bankId, [
            row("income", 2000, "Salary", "2026-06-01"),
          ]);
          await record(books);
          assert.deepEqual(await figures(books.workspaceId), expected(400), "off by default");

          await mark(books, true);
          assert.deepEqual(await figures(books.workspaceId), expected(200), "on");
          const { expensesByCategoryArray, debtPaymentsTotal } = await getAnalytics(
            books.workspaceId,
            "custom",
            june,
          );
          assert.ok(!expensesByCategoryArray.some(({ name }) => name === "Debt Payments"));
          assert.equal(debtPaymentsTotal, 0);

          await mark(books, false);
          assert.deepEqual(await figures(books.workspaceId), expected(400), "off again");
        });
      });
    }

    it("leaves other debts, the balance, payment history and what is due alone", async () => {
      await withBooks(async (books) => {
        const { workspaceId, debtId } = books;
        const loan = await debtsService.create(workspaceId, {
          name: "Loan",
          debtType: "loan",
          currentBalance: 5000,
        });
        assert.equal(loan.paymentsInTransactions, false);
        await statementsService.createPayment(workspaceId, loan.id, { amount: 70, paidAt: "2026-06-05" });
        await statementsService.createPayment(workspaceId, debtId, { amount: 200, paidAt: "2026-06-15" });

        const debtSide = async () => ({
          balance: (await debtsService.getById(workspaceId, debtId)).currentBalance,
          summary: await debtsService.getSummary(workspaceId),
          payments: await statementsService.listPayments(workspaceId, debtId),
          upcoming: await statementsService.listUpcomingDebtPayments(
            workspaceId,
            new Date("2026-06-18T12:00:00Z"),
          ),
          calendar: await calendarService.getMonth(workspaceId, "2026-06-01"),
        });
        const before = await debtSide();
        assert.equal((await figures(workspaceId)).expenses, 270);

        await mark(books, true);
        assert.equal((await figures(workspaceId)).expenses, 70, "the loan still counts");
        assert.deepEqual(await debtSide(), before);

        const exported = await createWorkspaceExport(workspaceId);
        assert.deepEqual(
          exported.data.debtsCredits
            .map((debt) => debt as { name: string; paymentsInTransactions: boolean })
            .map(({ name, paymentsInTransactions }) => `${name} ${paymentsInTransactions}`)
            .sort(),
          ["Card true", "Loan false"],
        );
      });
    });

    it("reaches the comparison, projections and trend", async () => {
      await withBooks(async (books) => {
        const { workspaceId, bankId, debtId } = books;
        for (const monthsAgo of [1, 2, 3, 4, 5]) {
          const date = addUtcDays(monthStart(monthsAgo), 5);
          await transactionsService.importRows(workspaceId, bankId, [
            row("expense", 200, "Card payment", date),
          ]);
          // Four times the usual payment last month, on the debt alone.
          await statementsService.createPayment(workspaceId, debtId, {
            amount: monthsAgo === 1 ? 800 : 200,
            paidAt: date,
          });
        }
        const lastMonth = () => getAnalytics(workspaceId, "custom", completedMonths(today, 1));

        const off = await lastMonth();
        assert.equal(off.spendingPrediction.projectedMonthlyExpenses, 1000 * 0.7 + 400 * 0.3);
        assert.equal(off.spendingPrediction.trendDirection, "declining");
        assert.equal(off.comparisons.expensesChange, 150);

        await mark(books, true);
        const on = await lastMonth();
        assert.equal(on.spendingPrediction.projectedMonthlyExpenses, 200);
        assert.equal(on.spendingPrediction.trendDirection, "stable");
        assert.equal(on.comparisons.expensesChange, 0);
      });
    });

    it("does not start the records at a payment that is left out", async () => {
      await withBooks(async (books) => {
        const { workspaceId, bankId, debtId } = books;
        await statementsService.createPayment(workspaceId, debtId, { amount: 200, paidAt: "2026-02-10" });
        await transactionsService.importRows(workspaceId, bankId, [
          row("expense", 200, "Card payment", "2026-05-10"),
        ]);
        const firstRecordDate = async () =>
          (await getAnalytics(workspaceId, "custom", june)).firstRecordDate;

        assert.equal(await firstRecordDate(), "2026-02-10");
        await mark(books, true);
        assert.equal(await firstRecordDate(), "2026-05-10");
      });
    });

    it("can be set while importing a statement, and is left alone when not mentioned", async () => {
      await withBooks(async ({ workspaceId, debtId }) => {
        const setting = async () =>
          (await debtsService.getById(workspaceId, debtId)).paymentsInTransactions;

        await statementsService.createStatement(workspaceId, debtId, {
          ...juneStatement,
          paymentsInTransactions: true,
        });
        assert.equal(await setting(), true);
        assert.equal((await figures(workspaceId)).expenses, 0);
        assert.equal((await statementsService.listPayments(workspaceId, debtId)).length, 1);

        await statementsService.createStatement(workspaceId, debtId, {
          ...juneStatement,
          periodStart: "2026-07-01",
          periodEnd: "2026-07-31",
          statementDate: "2026-07-31",
        });
        assert.equal(await setting(), true);
        await debtsService.update(workspaceId, debtId, { name: "Renamed" });
        assert.equal(await setting(), true);
      });
    });

    describe("days of runway", () => {
      const runway = async (workspaceId: string) =>
        (await getAnalytics(workspaceId, "yearly")).spendingPrediction.runway;

      async function withFallingCash(
        debtType: "loan" | "mortgage" | "credit_card" | "overdraft" | "other",
        run: (workspaceId: string, debtId: string) => Promise<void>,
      ) {
        await withBooks(async ({ workspaceId, bankId }) => {
          for (const monthsAgo of [1, 2, 3]) {
            await transactionsService.importRows(workspaceId, bankId, [
              row("expense", 300, "Repayment", addUtcDays(monthStart(monthsAgo), 4)),
            ]);
          }
          const debt = await debtsService.create(workspaceId, {
            name: "Debt",
            debtType,
            currentBalance: 5000,
          });
          await run(workspaceId, debt.id);
        });
      }

      for (const debtType of ["loan", "mortgage"] as const) {
        it(`returns for a ${debtType} whose payments are in the transactions`, async () => {
          await withFallingCash(debtType, async (workspaceId, debtId) => {
            const withoutPayments = await runway(workspaceId);
            assert.ok(withoutPayments?.days);

            await statementsService.createPayment(workspaceId, debtId, { amount: 300, paidAt: today });
            assert.equal(await runway(workspaceId), null, "off");

            await debtsService.update(workspaceId, debtId, { paymentsInTransactions: true });
            assert.deepEqual(await runway(workspaceId), withoutPayments);
          });
        });
      }

      for (const debtType of ["credit_card", "overdraft", "other"] as const) {
        it(`stays hidden for ${debtType}, where only the purchases may be recorded`, async () => {
          await withFallingCash(debtType, async (workspaceId, debtId) => {
            await statementsService.createPayment(workspaceId, debtId, { amount: 300, paidAt: today });
            await debtsService.update(workspaceId, debtId, { paymentsInTransactions: true });
            assert.equal(await runway(workspaceId), null);
          });
        });
      }

      it("stays hidden while any other debt leaves it uncertain", async () => {
        await withFallingCash("loan", async (workspaceId, debtId) => {
          await debtsService.update(workspaceId, debtId, { paymentsInTransactions: true });
          await statementsService.createPayment(workspaceId, debtId, { amount: 300, paidAt: today });
          const second = await debtsService.create(workspaceId, {
            name: "Second loan",
            debtType: "loan",
            currentBalance: 900,
          });
          await statementsService.createPayment(workspaceId, second.id, { amount: 90, paidAt: today });
          assert.equal(await runway(workspaceId), null);
        });
      });
    });
  },
);
