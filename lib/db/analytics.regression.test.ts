import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { transactions, users, workspaces } from "@/db/schema";
import { getAnalytics } from "./analytics";
import * as budgetsService from "./budgets";
import * as debtStatementsService from "./debt-statements";
import * as debtsService from "./debts-credits";
import * as accountsService from "./financial-accounts";
import {
  addUtcDays,
  completedMonths,
  countDays,
  formatUtcDate,
} from "./helpers";
import * as documentsService from "./transaction-documents";
import * as transactionsService from "./transactions";

const today = formatUtcDate(new Date());
const monthStart = (monthsAgo: number) =>
  monthsAgo === 0 ? `${today.slice(0, 7)}-01` : completedMonths(today, monthsAgo).startDate;
const monthEnd = (monthsAgo: number) => addUtcDays(monthStart(monthsAgo - 1), -1);

async function withWorkspace(run: (workspaceId: string) => Promise<void>) {
  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    name: "Figures test user",
    email: `figures-${userId.slice(0, 8)}@example.com`,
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
    await run(workspaceId);
  } finally {
    await db.delete(users).where(eq(users.id, userId));
  }
}

function add(
  workspaceId: string,
  type: "expense" | "giving" | "income",
  amount: number,
  date: string,
  accountId?: string,
) {
  return transactionsService.create(workspaceId, {
    type,
    amount,
    date,
    category: type === "income" ? "Salary" : type === "giving" ? "Tithe" : "Rent",
    accountId,
  });
}

function openAccount(
  workspaceId: string,
  openingBalance: number,
  openingDate: string,
  accountType: "checking" | "savings" | "other" = "checking",
) {
  return accountsService.create(workspaceId, {
    name: `${accountType} account`,
    accountClass: "asset",
    accountType,
    currency: "GBP",
    openingBalance,
    openingDate,
  });
}

const prediction = async (workspaceId: string) =>
  (await getAnalytics(workspaceId, "yearly")).spendingPrediction;

describe(
  "report figures regression",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    describe("days of runway", () => {
      it("divides the cash on hand by the pace it has been falling, giving included", async () => {
        await withWorkspace(async (workspaceId) => {
          const account = await openAccount(workspaceId, 4000, monthStart(6));
          for (const monthsAgo of [1, 2, 3]) {
            await add(workspaceId, "income", 1000, monthEnd(monthsAgo), account.id);
            await add(workspaceId, "expense", 1200, monthStart(monthsAgo), account.id);
            await add(workspaceId, "giving", 100, monthEnd(monthsAgo), account.id);
          }
          await add(workspaceId, "expense", 100, monthStart(0), account.id);

          const { runway } = await prediction(workspaceId);
          const days = countDays(completedMonths(today, 3));
          // Three months of 300 and this month's 100 leave 3000. The pace is 900 over those months.
          assert.deepEqual(runway, { days: Math.floor((3000 * days) / 900), basisMonths: 3 });
          assert.ok(runway!.days! > 290 && runway!.days! < 310);
        });
      });

      it("does not count down when cash is holding steady or growing", async () => {
        await withWorkspace(async (workspaceId) => {
          const checking = await openAccount(workspaceId, 1000, monthStart(6));
          const savings = await openAccount(workspaceId, 0, monthStart(6), "savings");
          await accountsService.createTransfer(workspaceId, {
            fromAccountId: checking.id,
            toAccountId: savings.id,
            amount: 600,
            date: monthStart(1),
          });

          assert.deepEqual((await prediction(workspaceId)).runway, { days: null, basisMonths: 3 });

          await add(workspaceId, "expense", 1000, today, checking.id);
          assert.deepEqual(
            (await prediction(workspaceId)).runway,
            { days: 0, basisMonths: 3 },
            "spent this month after steady months",
          );
        });
      });

      it("is withheld without a cash balance or a full month of history", async () => {
        await withWorkspace(async (workspaceId) => {
          await add(workspaceId, "expense", 500, monthStart(2));
          assert.equal((await prediction(workspaceId)).runway, null, "no account");

          await openAccount(workspaceId, 250000, monthStart(6), "other");
          assert.equal((await prediction(workspaceId)).runway, null, "no cash account");

          await openAccount(workspaceId, 5000, monthStart(0));
          assert.equal((await prediction(workspaceId)).runway, null, "opened this month");
        });
      });

      it("leaves out accounts that are not open yet and never adds two currencies", async () => {
        await withWorkspace(async (workspaceId) => {
          const checking = await openAccount(workspaceId, 1200, monthStart(3));
          for (const monthsAgo of [1, 2, 3]) {
            await add(workspaceId, "expense", 300, monthStart(monthsAgo), checking.id);
          }
          const expected = {
            days: Math.floor((300 * countDays(completedMonths(today, 3))) / 900),
            basisMonths: 3,
          };
          assert.deepEqual((await prediction(workspaceId)).runway, expected);

          await openAccount(workspaceId, 3000, addUtcDays(today, 30), "savings");
          assert.deepEqual((await prediction(workspaceId)).runway, expected);

          await db.update(workspaces).set({ currency: "JPY" }).where(eq(workspaces.id, workspaceId));
          await accountsService.create(workspaceId, {
            name: "Yen",
            accountClass: "asset",
            accountType: "savings",
            currency: "JPY",
            openingBalance: 30000,
            openingDate: monthStart(1),
          });
          assert.equal((await prediction(workspaceId)).runway, null);
        });
      });

      it("is withheld when money may be missing from the balance", async () => {
        await withWorkspace(async (workspaceId) => {
          const account = await openAccount(workspaceId, 5000, monthStart(6));
          await add(workspaceId, "expense", 300, monthEnd(1), account.id);
          assert.notEqual((await prediction(workspaceId)).runway, null);

          const unassigned = await add(workspaceId, "expense", 900, today);
          assert.equal((await prediction(workspaceId)).runway, null, "unassigned transaction");
          await transactionsService.remove(workspaceId, unassigned.id);

          const debt = await debtsService.create(workspaceId, {
            name: "Card",
            debtType: "credit_card",
            currentBalance: 800,
          });
          await debtStatementsService.createPayment(workspaceId, debt.id, {
            amount: 200,
            paidAt: today,
          });
          assert.equal((await prediction(workspaceId)).runway, null, "debt payment");
        });
      });
    });

    describe("spending trend", () => {
      it("reports nothing until a user has a full month of records", async () => {
        await withWorkspace(async (workspaceId) => {
          await add(workspaceId, "income", 2000, addUtcDays(monthStart(1), 5));
          await add(workspaceId, "expense", 900, today);

          const result = await prediction(workspaceId);
          assert.equal(result.trendDirection, null);
          assert.equal(result.projectedMonthlyExpenses, null);
          assert.equal(result.projectedMonthlyIncome, null);
          assert.match(result.insight, /Not enough history/);
        });
      });

      it("averages only the months a newer user has records for", async () => {
        await withWorkspace(async (workspaceId) => {
          await add(workspaceId, "income", 2000, monthStart(1));
          await add(workspaceId, "expense", 900, monthEnd(1));
          const single = await prediction(workspaceId);
          assert.equal(single.trendDirection, null);
          assert.equal(single.projectedMonthlyExpenses, 900);

          await add(workspaceId, "income", 2000, monthStart(2));
          await add(workspaceId, "expense", 900, monthEnd(2));
          const result = await prediction(workspaceId);
          assert.equal(result.trendDirection, "stable");
          assert.equal(result.projectedMonthlyExpenses, 900);
          assert.equal(result.projectedMonthlyIncome, 2000);
        });
      });

      it("counts one payday a month when pay lands on the last day", async () => {
        await withWorkspace(async (workspaceId) => {
          for (const monthsAgo of [1, 2, 3, 4, 5]) {
            await add(workspaceId, "income", 2000, monthEnd(monthsAgo));
          }
          const result = await prediction(workspaceId);
          assert.equal(result.projectedMonthlyIncome, 2000);
          assert.equal(result.trendDirection, "stable");
        });
      });

      it("reports higher spending on every report period, not only short ones", async () => {
        await withWorkspace(async (workspaceId) => {
          for (const monthsAgo of [2, 3, 4, 5, 6, 7]) {
            await add(workspaceId, "expense", 500, monthEnd(monthsAgo));
          }
          await add(workspaceId, "expense", 1500, monthEnd(1));

          for (const period of ["weekly", "monthly", "yearly"] as const) {
            const { spendingPrediction } = await getAnalytics(workspaceId, period);
            assert.equal(spendingPrediction.trendDirection, "declining", period);
            assert.match(spendingPrediction.insight, /higher than usual/, period);
          }
        });
      });

      it("gives no percentage change against a period that predates the records", async () => {
        await withWorkspace(async (workspaceId) => {
          await add(workspaceId, "expense", 100, addUtcDays(today, -35));
          await add(workspaceId, "expense", 900, today);

          const partial = await getAnalytics(workspaceId, "monthly");
          assert.equal(partial.comparisons.expensesChange, null);

          await add(workspaceId, "expense", 200, addUtcDays(today, -59));
          const covered = await getAnalytics(workspaceId, "monthly");
          assert.equal(covered.comparisons.expensesChange, 200);
        });
      });
    });

    it("lists only budgets that cover the given date, even once copied forward", async () => {
      await withWorkspace(async (workspaceId) => {
        const monthly = (category: string, month: string, endDate: string) =>
          budgetsService.create(workspaceId, {
            category,
            amount: 100,
            period: "monthly",
            startDate: `${month}-01`,
            endDate,
            type: "expense",
          });
        await monthly("November", "2026-11", "2026-11-30");
        const december = await monthly("December", "2026-12", "2026-12-31");
        await budgetsService.create(workspaceId, {
          category: "Annual",
          amount: 1200,
          period: "yearly",
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          type: "expense",
        });

        const on = async (date: string) =>
          (await budgetsService.getWithSpending(workspaceId, "monthly", date)).map(
            (budget) => `${budget.category} ${budget.startDate}`,
          );
        assert.deepEqual(await on("2026-12-01"), ["December 2026-12-01"]);
        assert.deepEqual(await on("2026-11-30"), ["November 2026-11-01"]);

        await budgetsService.copyForward(workspaceId, december.id);
        assert.deepEqual(await on("2026-12-31"), ["December 2026-12-01"]);
        assert.deepEqual(await on("2027-01-01"), ["December 2027-01-01"]);

        // Settings still lists lapsed budgets so they can be copied forward.
        const all = await budgetsService.getWithSpending(workspaceId);
        assert.deepEqual(all.map((budget) => budget.category).sort(), ["Annual", "December", "November"]);
      });
    });

    it("pages through same-day transactions without repeating or skipping any", async () => {
      await withWorkspace(async (workspaceId) => {
        const rows = Array.from({ length: 60 }, (_, index) => ({
          lineNumber: index + 1,
          amount: index + 1,
          date: "2026-12-01",
          type: "giving" as const,
          category: "Tithe",
          payee: null,
          notes: `Row ${index}`,
          tags: [],
          externalId: `row-${index}`,
        }));
        await transactionsService.importRows(workspaceId, null, rows);
        // Import stamps rows one by one, so make every row tie.
        await db
          .update(transactions)
          .set({ createdAt: new Date("2026-12-01T12:00:00Z") })
          .where(eq(transactions.workspaceId, workspaceId));

        const readPages = async (readPage: (page: number) => Promise<{ rows: { id: string }[] }>) => {
          const ids: string[] = [];
          for (let page = 0; page < 12; page++) {
            ids.push(...(await readPage(page)).rows.map((row) => row.id));
          }
          return ids;
        };
        const ids = await readPages((page) =>
          transactionsService.listPaginated(workspaceId, {}, page, 5),
        );
        assert.equal(new Set(ids).size, 60);
        assert.deepEqual(ids, [...ids].sort().reverse());
        assert.deepEqual(
          (await transactionsService.list(workspaceId)).map((row) => row.id),
          ids,
        );

        const reviewed = await readPages((page) =>
          documentsService.listMissingForGiving(workspaceId, "2026-12-01", "2026-12-01", page, 5),
        );
        assert.deepEqual(reviewed, ids);
      });
    });
  },
);
