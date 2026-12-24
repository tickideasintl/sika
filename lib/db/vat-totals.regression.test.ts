import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { incomeAllocations, transactions, users } from "@/db/schema";
import { analyzeTransactionImport } from "@/lib/transaction-import";
import { exampleProjects } from "@/lib/project-examples.fixture";
import { createRecurringMoneyOccurrences, fixedClock } from "@/lib/recurring-money-occurrences";
import { getAnalytics } from "./analytics";
import * as budgets from "./budgets";
import * as clients from "./clients";
import * as accounts from "./financial-accounts";
import { getProgress } from "./giving-commitments";
import { addUtcDays, completedMonths, formatUtcDate } from "./helpers";
import { getNetWorthSummary } from "./net-worth";
import { listBudgetLimits } from "./notifications";
import { saveExampleProject } from "./project-examples.fixture";
import * as projects from "./projects";
import * as recurring from "./recurring-outgoings";
import {
  applyChristianStewardshipPreset, createPlanVersion, getAllocationOverview, getReserveSummary, recordReserveFulfillment,
} from "./stewardship-allocations";
import * as ledger from "./transactions";
import { getVatPosition, updateVatSettings } from "./vat";
import * as workspaces from "./workspaces";

const START = "2026-10-01";
const quarter = { startDate: START, endDate: "2026-12-31" };
const november = { startDate: "2026-11-01", endDate: "2026-11-30" };
const paid = { type: "expense" as const, category: "Costs", date: "2026-11-10" };
const received = { type: "income" as const, category: "Sales", date: "2026-11-10" };

/** What has moved so far on the HDMI job in the design. */
const JOB = [
  { type: "income", amount: 5760, vatAmount: 960, date: "2026-11-12", category: "Sales" },
  { type: "expense", amount: 280, vatAmount: 0, date: "2026-10-06", category: "Samples" },
  { type: "expense", amount: 56, vatAmount: 56, date: "2026-10-08", category: "Import VAT" },
  { type: "expense", amount: 720, vatAmount: 120, date: "2026-11-02", category: "Partners" },
  { type: "expense", amount: 1730, vatAmount: 0, date: "2026-11-16", category: "Production" },
  { type: "expense", amount: 34, vatAmount: 0, date: "2026-11-20", category: "Labels" },
  { type: "expense", amount: 200, vatAmount: 0, date: "2026-12-01", category: "Partners" },
] as const;

describe("totals without VAT", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  const userId = crypto.randomUUID();

  before(async () => {
    await db.insert(users).values({ id: userId, name: "VAT totals", email: `vat-totals-${userId}@example.com` });
  });
  after(async () => {
    await db.delete(users).where(eq(users.id, userId));
  });

  /** A business with VAT on, or the same one without it, whose payments then carry no VAT. */
  async function books({ vat = true, opening = 0, openingBalance = 10_000, openingDate = "2026-09-01" } = {}) {
    const { id } = await workspaces.create(userId, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    if (vat) await updateVatSettings(userId, id, { startDate: START, openingBalance: opening });
    const bank = await accounts.create(id, {
      name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance, openingDate,
    });
    const add = ({ vatAmount, vatSettlement, ...payment }: ledger.CreateInput) => ledger.create(id, {
      accountId: bank.id, ...payment, ...(vat && { vatAmount, vatSettlement }),
    });
    const report = (range = quarter) => getAnalytics(id, "custom", range);
    const balance = async () => (await accounts.getById(id, bank.id)).currentBalance;
    const setAside = async (key = "tithe") =>
      ((await getReserveSummary(id)).find(({ bucket }) => bucket.key === key)?.reservedMinor ?? 0) / 100;
    return { id, bank, add, report, balance, setAside };
  }
  type Books = Awaited<ReturnType<typeof books>>;

  const addJob = async (b: Books) => {
    for (const payment of JOB) await b.add(payment);
  };
  const figures = async (b: Books) => {
    const { totalIncome, totalExpenses, netBalance } = await b.report();
    return [totalIncome, totalExpenses, netBalance, await b.setAside()];
  };

  it("gives the design's figures, where the same payments without VAT keep today's", async () => {
    const withVat = await books({ opening: 1240 });
    const without = await books({ vat: false });
    for (const b of [withVat, without]) {
      await applyChristianStewardshipPreset(b.id, START);
      await addJob(b);
    }
    assert.deepEqual(await figures(withVat), [4800, 2844, 1956, 480]);
    assert.deepEqual(await figures(without), [5760, 3020, 2740, 576]);

    for (const b of [withVat, without]) await b.add({ ...paid, category: "VAT", amount: 1240, vatSettlement: true });
    assert.deepEqual(await figures(withVat), [4800, 2844, 1956, 480]);
    assert.deepEqual(await figures(without), [5760, 4260, 1500, 576]);

    for (const b of [withVat, without]) await b.add({ ...received, category: "VAT", amount: 300, vatSettlement: true });
    assert.deepEqual(await figures(withVat), [4800, 2844, 1956, 480]);
    assert.deepEqual(await figures(without), [6060, 4260, 1800, 606]);
    assert.equal(await withVat.balance(), await without.balance());
  });

  it("counts a payment nobody has checked in full", async () => {
    const b = await books();
    await applyChristianStewardshipPreset(b.id, START);
    await b.add({ ...received, amount: 5760 });
    await b.add({ ...received, amount: 100, vatAmount: 0 });
    assert.deepEqual(await figures(b), [5860, 0, 5860, 586]);
  });

  describe("in Reports", () => {
    it("leaves VAT out of categories and trends, and lists no category that is only VAT", async () => {
      const b = await books();
      await addJob(b);
      await b.add({ ...paid, category: "VAT", amount: 1240, vatSettlement: true });
      const report = await b.report();
      assert.deepEqual(report.incomeByCategoryArray, [{ name: "Sales", value: 4800 }]);
      assert.deepEqual(report.expensesByCategoryArray, [
        { name: "Production", value: 1730 }, { name: "Partners", value: 800 },
        { name: "Samples", value: 280 }, { name: "Labels", value: 34 },
      ]);
      assert.deepEqual(report.monthlyTrends, [
        { month: "2026-10", income: 0, expenses: 280, givings: 0 },
        { month: "2026-11", income: 4800, expenses: 2364, givings: 0 },
        { month: "2026-12", income: 0, expenses: 200, givings: 0 },
      ]);
      assert.equal(report.dailyTrends.find(({ date }) => date === "2026-11-02")?.expenses, 600);
      assert.equal(report.transactionCount, 8, "HMRC payments are still transactions");
      const sums = await ledger.sumByTypeAndCategory(b.id, quarter.startDate, quarter.endDate);
      assert.equal(sums.find(({ category }) => category === "Partners")?.total, "800.00");
    });

    it("compares periods without VAT", async () => {
      const b = await books();
      await b.add({ ...paid, date: START, amount: 10 });
      await b.add({ ...received, date: "2026-10-09", amount: 1200, vatAmount: 200 });
      await b.add({ ...paid, date: "2026-10-10", amount: 600, vatAmount: 100 });
      await b.add({ ...paid, date: "2026-10-11", amount: 900, vatSettlement: true });
      await b.add({ ...received, amount: 1500 });
      await b.add({ ...paid, amount: 1200, vatAmount: 200 });
      const { comparisons } = await b.report(november);
      assert.deepEqual([comparisons.incomeChange, comparisons.expensesChange, comparisons.netBalanceChange], [50, 100, 0]);
    });

    it("projects months without VAT, and paying HMRC does not look like more spending", async () => {
      const b = await books();
      const today = formatUtcDate(new Date());
      for (const months of [1, 2, 3]) {
        const date = addUtcDays(completedMonths(today, months).startDate, 4);
        await b.add({ ...received, date, amount: 2400, vatAmount: 400 });
        await b.add({ ...paid, date, amount: 1200, vatAmount: 200 });
      }
      await b.add({ ...paid, date: completedMonths(today, 1).startDate, amount: 5000, vatSettlement: true });
      const { spendingPrediction } = await b.report();
      assert.equal(spendingPrediction.projectedMonthlyIncome, 2000);
      assert.equal(spendingPrediction.projectedMonthlyExpenses, 1000);
      assert.equal(spendingPrediction.trendDirection, "stable");
    });
  });

  describe("in budgets", () => {
    const budget = (b: Books, category: string, amount: number, type: "expense" | "income" = "expense") =>
      budgets.create(b.id, { category, amount, type, period: "monthly", ...november });

    it("spends, carries forward and warns without VAT", async () => {
      const b = await books();
      const costs = await budget(b, "Costs", 1000);
      await budget(b, "VAT", 500);
      await b.add({ ...paid, amount: 960, vatAmount: 160 });
      await b.add({ ...paid, category: "VAT", amount: 1240, vatSettlement: true });
      const spent = async () => (await budgets.getWithSpending(b.id)).map(({ category, spent }) => [category, spent]).sort();
      const warnings = async () => (await listBudgetLimits(b.id, userId, "2026-11-15")).map(({ description }) => description);
      assert.deepEqual(await spent(), [["Costs", 800], ["VAT", 0]]);
      assert.deepEqual(await warnings(), ["80% of budget used"]);
      const { id } = await b.add({ ...paid, amount: 240, vatAmount: 40 });
      assert.deepEqual(await warnings(), ["100% of budget used"]);
      await ledger.remove(b.id, id);
      const next = await budgets.copyForward(b.id, costs.id, { carryRemaining: true });
      assert.equal(next.amount, "1200.00");
      assert.equal((await budgets.list(b.id)).find((row) => row.id === costs.id)?.amount, "1000.00", "amounts stay as set");
    });

    it("counts projected income as received without VAT", async () => {
      const b = await books();
      await budget(b, "Sales", 5000, "income");
      await b.add({ ...received, amount: 5760, vatAmount: 960 });
      await b.add({ ...received, amount: 300, vatSettlement: true });
      assert.deepEqual((await budgets.getWithSpending(b.id)).map(({ spent, remaining }) => [spent, remaining]), [[4800, 200]]);
    });
  });

  describe("in safe to spend", () => {
    const safe = async (b: Books, range = quarter) => {
      const { available, vatRefundOwed, remaining } = (await b.report(range)).safeToSpendBreakdown;
      return [available, vatRefundOwed, remaining];
    };

    it("leaves out VAT collected, which is not a refund", async () => {
      const b = await books();
      await b.add({ ...received, amount: 5760, vatAmount: 960 });
      assert.deepEqual(await safe(b), [4800, 0, 4800]);
    });

    it("takes off a refund until HMRC pays it", async () => {
      const b = await books();
      await b.add({ ...received, amount: 6000, vatAmount: 0 });
      await b.add({ ...paid, amount: 1504, vatAmount: 1284 });
      assert.deepEqual(await safe(b), [5780, 1284, 4496]);
      assert.equal(await b.balance(), 14_496, "what is left is what reached the bank");
      const part = await b.add({ ...received, date: "2026-12-10", amount: 1000, vatSettlement: true });
      assert.deepEqual(await safe(b), [5780, 284, 5496]);
      assert.deepEqual(await safe(b, november), [5780, 1284, 4496], "still owed at the end of November");
      await ledger.update(b.id, part.id, { amount: 1284 });
      assert.deepEqual(await safe(b), [5780, 0, 5780]);
    });

    it("includes a refund owed from before VAT started, and none before that day", async () => {
      const b = await books({ opening: -300 });
      await b.add({ ...received, date: "2026-09-15", amount: 1000 });
      await b.add({ ...received, amount: 1000, vatAmount: 0 });
      assert.deepEqual(await safe(b), [1000, 300, 700]);
      assert.deepEqual(await safe(b, { startDate: "2026-09-01", endDate: "2026-09-30" }), [1000, 0, 1000]);
    });

    it("counts a payment from before VAT started in full until its VAT is added", async () => {
      const b = await books({ opening: 200 });
      const earlier = await b.add({ ...received, date: "2026-09-15", amount: 1200 });
      await b.add({ ...paid, amount: 200, vatSettlement: true });
      const year = { startDate: "2026-01-01", endDate: "2026-12-31" };
      assert.deepEqual(await safe(b, year), [1200, 0, 1200]);
      await ledger.update(b.id, earlier.id, { vatAmount: 200 });
      assert.deepEqual(await safe(b, year), [1000, 0, 1000]);
      assert.equal((await getVatPosition(b.id))?.owed, 0, "the opening amount already covered it");
    });

    it("leaves pending payments out of the refund, as it does from what is available", async () => {
      const b = await books();
      await b.add({ ...received, amount: 2000, vatAmount: 0 });
      const bill = await b.add({ ...paid, amount: 1504, vatAmount: 1284, status: "pending" });
      assert.deepEqual(await safe(b), [2000, 0, 2000]);
      assert.equal((await getVatPosition(b.id))?.owed, -1284);
      await ledger.update(b.id, bill.id, { status: "cleared" });
      assert.deepEqual(await safe(b), [1780, 1284, 496]);
    });

    it("never takes anything off with VAT off", async () => {
      const b = await books({ vat: false });
      await b.add({ ...received, amount: 2000 });
      await b.add({ ...paid, amount: 1504 });
      assert.deepEqual(await safe(b), [496, 0, 496]);
    });
  });

  describe("in money set aside for giving", () => {
    const entries = (id: string) =>
      db.select().from(incomeAllocations).where(eq(incomeAllocations.sourceTransactionId, id));

    it("follows the VAT and the HMRC mark, whichever way they change", async () => {
      const b = await books();
      await applyChristianStewardshipPreset(b.id, START);
      const { id } = await b.add({ ...received, amount: 5760 });
      assert.equal(await b.setAside(), 576);
      for (const [change, tithe] of [
        [{ vatAmount: 960 }, 480], [{ vatAmount: 0 }, 576], [{ vatAmount: 960 }, 480], [{ vatSettlement: true }, 0],
        [{ vatSettlement: false }, 576], [{ vatAmount: 960 }, 480], [{ vatAmount: null }, 576],
        [{ amount: 1200, vatAmount: 200 }, 100], [{ amount: 1320 }, 112],
      ] as const) {
        await ledger.update(b.id, id, change);
        assert.equal(await b.setAside(), tithe, JSON.stringify(change));
      }
      const before = await entries(id);
      await ledger.update(b.id, id, { vatAmount: 200, notes: "Nothing new" });
      assert.deepEqual(await entries(id), before);
    });

    it("sets nothing aside from income recorded before opting in when its VAT is checked", async () => {
      const b = await books();
      const earlier = await b.add({ ...received, amount: 120 });
      await applyChristianStewardshipPreset(b.id, START);
      await ledger.update(b.id, earlier.id, { vatAmount: 20 });
      await ledger.update(b.id, earlier.id, { vatSettlement: true });
      await ledger.update(b.id, earlier.id, { vatSettlement: false });
      assert.deepEqual(await entries(earlier.id), []);
      const wronglyMarked = await b.add({ ...received, amount: 1200, vatSettlement: true });
      assert.equal(await b.setAside(), 0);
      await ledger.update(b.id, wronglyMarked.id, { vatAmount: 200, vatSettlement: false });
      assert.equal(await b.setAside(), 100);
    });

    it("can be corrected after the payment is reconciled", async () => {
      const b = await books();
      await applyChristianStewardshipPreset(b.id, START);
      const { id } = await b.add({ ...received, amount: 5760 });
      await accounts.reconcile(b.id, b.bank.id, { statementDate: "2026-11-30", statementBalance: 15_760 });
      await ledger.update(b.id, id, { vatAmount: 960 });
      assert.deepEqual([await b.setAside(), await b.balance()], [480, 15_760]);
    });

    it("leaves a recorded gift alone, and counts what was over towards the next one", async () => {
      const b = await books();
      const plan = await applyChristianStewardshipPreset(b.id, START);
      const sale = await b.add({ ...received, amount: 5760 });
      const { transactionId } = await recordReserveFulfillment(b.id, userId, {
        bucketId: plan.buckets[0].id, date: "2026-11-15", amountMinor: 57_600,
      });
      const gift = await ledger.getById(b.id, transactionId);
      await ledger.update(b.id, sale.id, { vatAmount: 960 });
      const tithe = async () => {
        const row = (await getReserveSummary(b.id)).find(({ bucket }) => bucket.isTithe)!;
        return [row.reservedMinor, row.fulfilledMinor, row.remainingReserveMinor];
      };
      assert.deepEqual(await tithe(), [48_000, 57_600, 0]);
      assert.deepEqual(await ledger.getById(b.id, transactionId), gift);
      await b.add({ ...received, amount: 1200, vatAmount: 200 });
      assert.deepEqual(await tithe(), [58_000, 57_600, 400]);
    });

    it("keeps a gross plan on the gross amount, and never asks for one on an HMRC refund", async () => {
      const b = await books();
      await createPlanVersion(b.id, {
        name: "Gross", incomeBasis: "gross", effectiveDate: START,
        buckets: [{ key: "tithe", name: "Tithe", basisPoints: 1000, isTithe: true }],
      });
      await b.add({ ...received, amount: 1200, vatAmount: 200, grossIncomeAmount: 1100 });
      assert.equal(await b.setAside(), 110);
      const refund = await b.add({ ...received, amount: 300, grossIncomeAmount: 300 });
      assert.equal(await b.setAside(), 140);
      await ledger.update(b.id, refund.id, { vatSettlement: true });
      assert.equal(await b.setAside(), 110);
      await b.add({ ...received, amount: 400, vatSettlement: true, payee: "HMRC" });
      await b.add({ ...received, amount: 50, payee: "Client" });
      const { missingGross } = await getAllocationOverview(b.id, quarter.endDate);
      assert.deepEqual(missingGross.map(({ name }) => name), ["Client"]);
    });

    it("compares giving with income without VAT", async () => {
      const b = await books();
      await b.add({ ...received, amount: 5760, vatAmount: 960 });
      await b.add({ ...received, amount: 300, vatSettlement: true });
      await b.add({ type: "giving", category: "Offering", date: "2026-11-12", amount: 480 });
      const { periodIncome, givingRate } = await getProgress(b.id, quarter.startDate, quarter.endDate);
      assert.deepEqual([periodIncome, givingRate], [4800, 10]);
    });

    it("previews pending income without VAT", async () => {
      const b = await books();
      await applyChristianStewardshipPreset(b.id, START);
      await b.add({ ...received, amount: 5760, vatAmount: 960, status: "pending" });
      await b.add({ ...received, amount: 300, vatSettlement: true, status: "pending" });
      const { pending } = await getAllocationOverview(b.id, quarter.endDate);
      assert.deepEqual(pending.map(({ preview }) => preview.incomeMinor), [480_000]);
    });
  });

  describe("does not change what follows the bank", () => {
    /** The same work done with VAT on and off, which must end in the same place. */
    const same = async <Result>(work: (b: Books) => Promise<Result>, options: Parameters<typeof books>[0] = {}) => {
      const [on, off] = [await work(await books(options)), await work(await books({ ...options, vat: false }))];
      assert.deepEqual(on, off);
      return on;
    };

    it("balances, transfers and reconciliation, while net worth adds only the VAT", async () => {
      const netWorth: number[] = [];
      const result = await same(async (b) => {
        await addJob(b);
        await b.add({ ...paid, amount: 1240, vatSettlement: true });
        const savings = await accounts.create(b.id, {
          name: "Savings", accountClass: "asset", accountType: "savings", currency: "GBP", openingBalance: 0, openingDate: "2026-09-01",
        });
        await accounts.createTransfer(b.id, { fromAccountId: b.bank.id, toAccountId: savings.id, amount: 960, date: "2026-12-02" });
        const saved = (await accounts.getById(b.id, savings.id)).currentBalance;
        const { reconciled } = await accounts.reconcile(b.id, b.bank.id, { statementDate: "2026-12-31", statementBalance: 10_540 });
        netWorth.push((await getNetWorthSummary(b.id)).netWorth);
        return [await b.balance(), saved, reconciled];
      });
      assert.deepEqual(result, [10_540, 960, true]);
      assert.deepEqual(netWorth, [11_500 + 456, 11_500], "HMRC was paid £1,240 against £784 owed");
    });

    it("how long the money lasts", async () => {
      const today = formatUtcDate(new Date());
      const runway = await same(async (b) => {
        for (const months of [1, 2, 3]) {
          await b.add({ ...paid, date: completedMonths(today, months).startDate, amount: 1200, vatAmount: 200 });
        }
        await b.add({ ...paid, date: completedMonths(today, 1).startDate, amount: 600, vatSettlement: true });
        return (await b.report()).spendingPrediction.runway;
      }, { openingDate: completedMonths(today, 4).startDate });
      assert.equal(runway?.basisMonths, 3);
      assert.ok(runway?.days && runway.days > 0);
    });

    it("matching a bank file to a payment already entered", async () => {
      const kinds = await same(async (b) => {
        await b.add({ ...paid, amount: 720, vatAmount: 120 });
        const file = (amount: string) => analyzeTransactionImport(`Date,Amount,Notes\n2026-11-11,-${amount},KWAME`, undefined, "GBP").validRows;
        const asked = async (amount: string) =>
          ((await ledger.reviewImport(b.id, b.bank.id, file(amount))).questions ?? []).flatMap(({ options }) => options.map(({ kind }) => kind));
        return [await asked("720.00"), await asked("600.00")];
      });
      assert.deepEqual(kinds, [["payment"], []]);
    });

    it("matching a payment to an outgoing", async () => {
      const occurrences = createRecurringMoneyOccurrences(fixedClock("2026-11-15T12:00:00Z"));
      const result = await same(async (b) => {
        await recurring.create(b.id, { name: "Studio", amount: 720, category: "Costs", dayOfMonth: 10, startDate: "2026-11-01" });
        const payment = await b.add({ ...paid, amount: 720, vatAmount: 120 });
        const month = async () => (await occurrences.month(b.id, "2026-11-01")).occurrences[0];
        await occurrences.settle(b.id, { action: "match", occurrenceId: (await month()).id, transactionId: payment.id });
        const { recordedAmount, outstandingAmount, status } = await month();
        return [recordedAmount, outstandingAmount, status];
      });
      assert.deepEqual(result, [720, 0, "settled"]);
    });

    it("what a client still has to pay back", async () => {
      const result = await same(async (b) => {
        const { id: clientId } = await clients.create(b.id, { name: "Client" });
        await b.add({ ...paid, amount: 120, vatAmount: 20, clientId });
        await b.add({ ...received, amount: 48, vatAmount: 8, clientId });
        const [{ fronted, received: back, notYetRecovered }] = await clients.listWithRollups(b.id);
        return [fronted, back, notYetRecovered];
      });
      assert.deepEqual(result, [120, 48, 72]);
    });

    it("what a project's client and suppliers still have to be paid, or its profit", async () => {
      const b = await books({ opening: 1240 });
      await saveExampleProject(b.id, exampleProjects().hdmi);
      const project = projects.summarise((await projects.list(b.id))[0]);
      assert.deepEqual(
        [project.client_to_pay_with_vat, project.you_to_pay_with_vat, project.expected_profit, project.received_less_spent],
        [8640, 7334.4, 3175.6, 1956],
      );
      const [{ date }] = await db.select({ date: transactions.date }).from(transactions)
        .where(eq(transactions.workspaceId, b.id)).orderBy(transactions.date).limit(1);
      const { netBalance } = await b.report({ startDate: date, endDate: "2027-12-31" });
      assert.equal(netBalance, project.received_less_spent, "Reports and the project now agree");
      assert.equal((await getVatPosition(b.id))?.owed, 1240 + 784);
    });
  });
});
