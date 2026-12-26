import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as getSuggestion } from "@/app/api/transactions/refund-suggestion/route";
import { PATCH as patchTransaction } from "@/app/api/transactions/[id]/route";
import { POST as postTransaction } from "@/app/api/transactions/route";
import { db } from "@/db/client";
import { incomeAllocations, transactions, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { createRecurringMoneyOccurrences, fixedClock } from "@/lib/recurring-money-occurrences";
import { statementCsv } from "@/lib/transaction-statement";
import { getAnalytics } from "./analytics";
import * as budgets from "./budgets";
import * as clients from "./clients";
import * as accounts from "./financial-accounts";
import * as invoices from "./invoices";
import { getNetWorthSummary } from "./net-worth";
import * as projects from "./projects";
import * as recurring from "./recurring-outgoings";
import { applyChristianStewardshipPreset, createPlanVersion, getReserveSummary, recordReserveFulfillment } from "./stewardship-allocations";
import { getTransactionStatement } from "./transaction-statement";
import * as ledger from "./transactions";
import { getVatPosition, updateVatSettings } from "./vat";
import { getVatByQuarter, listCounted } from "./vat-by-quarter";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const november = { startDate: "2026-11-01", endDate: "2026-11-30" };
const december = { startDate: "2026-12-01", endDate: "2026-12-31" };
const quarter = { startDate: "2026-10-01", endDate: "2026-12-31" };
const bought = { type: "expense" as const, payee: "Amazon", category: "Shopping", amount: 50, date: "2026-11-03" };
const back = { type: "income" as const, payee: "Amazon", category: "Other income", amount: 20, date: "2026-12-02" };
const sale = { type: "income" as const, payee: "Juno Cafe", category: "Sales", amount: 600, date: "2026-11-10" };
const paidBack = { type: "expense" as const, payee: "Juno Cafe", category: "Costs", amount: 120, date: "2026-12-05" };

describe("refunds", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let current: string;

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, viewer].map((id) => ({ id, name: "Person", email: `refunds-${id}@example.com` })));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": current }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });
  after(async () => {
    mock.restoreAll();
    for (const id of [owner, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  async function books({ vat = null as "invoices" | "payments" | null } = {}) {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    await db.insert(workspaceMemberships).values({ workspaceId: id, userId: viewer, role: "viewer" });
    if (vat) await updateVatSettings(owner, id, { startDate: "2026-10-01", basis: vat });
    const bank = await accounts.create(id, {
      name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 1000, openingDate: "2026-09-01",
    });
    current = id;
    return {
      id, bank,
      add: (payment: ledger.CreateInput) => ledger.create(id, { accountId: bank.id, ...payment }),
      mark: (payment: string, category = "Shopping") => ledger.update(id, payment, { isRefund: true, category }),
      report: async (range: { startDate: string; endDate: string }) => {
        const { totalIncome, totalExpenses, netBalance, expensesByCategoryArray, incomeByCategoryArray } = await getAnalytics(id, "custom", range);
        return { totalIncome, totalExpenses, netBalance, expensesByCategoryArray, incomeByCategoryArray };
      },
      setAside: async () => ((await getReserveSummary(id)).find(({ bucket }) => bucket.isTithe)?.reservedMinor ?? 0) / 100,
    };
  }
  /** What follows the bank, which a mark never moves. */
  const bankFigures = async (w: string) => ({
    accounts: (await accounts.list(w)).map(({ currentBalance }) => currentBalance), netWorth: (await getNetWorthSummary(w)).netWorth,
  });
  const totals = ({ totalIncome, totalExpenses, netBalance }: { totalIncome: number; totalExpenses: number; netBalance: number }) =>
    [totalIncome, totalExpenses, netBalance];

  describe("in Reports and budgets", () => {
    it("lowers spending in the month the money came back, and leaves the month it was spent", async () => {
      const b = await books();
      await b.add(bought);
      await b.add({ ...bought, amount: 70, date: "2026-12-01" });
      const { id } = await b.add(back);
      const [before, bank] = [await b.report(november), await bankFigures(b.id)];
      assert.deepEqual(totals(await b.report(december)), [20, 70, -50]);

      await b.mark(id);
      assert.deepEqual(await b.report(november), before);
      const after = await b.report(december);
      assert.deepEqual(totals(after), [0, 50, -50]);
      assert.deepEqual(after.expensesByCategoryArray.map(({ name, value }) => [name, value]), [["Shopping", 50]]);
      assert.deepEqual(after.incomeByCategoryArray, []);
      assert.deepEqual(await bankFigures(b.id), bank);

      await ledger.update(b.id, id, { isRefund: false, category: back.category });
      assert.deepEqual(totals(await b.report(december)), [20, 70, -50]);
    });

    it("lowers income when a client is paid back", async () => {
      const b = await books();
      await b.add({ ...sale, date: "2026-12-01" });
      const { id } = await b.add(paidBack);
      const bank = await bankFigures(b.id);
      await b.mark(id, "Sales");
      const after = await b.report(december);
      assert.deepEqual(totals(after), [480, 0, 480]);
      assert.deepEqual(after.incomeByCategoryArray.map(({ name, value }) => [name, value]), [["Sales", 480]]);
      assert.deepEqual(await bankFigures(b.id), bank);
    });

    it("can take a category, a budget and a whole month below zero", async () => {
      const b = await books();
      const budget = { category: "Shopping", type: "expense" as const, amount: 100, period: "monthly" as const, ...december };
      const { id: budgetId } = await budgets.create(b.id, budget);
      await b.add(bought);
      await b.add({ ...back, isRefund: true, category: "Shopping" });
      const after = await b.report(december);
      assert.deepEqual(totals(after), [0, -20, 20]);
      assert.deepEqual(after.expensesByCategoryArray.map(({ name, value }) => [name, value]), [["Shopping", -20]]);
      const [spending] = await budgets.getWithSpending(b.id);
      assert.deepEqual([spending.spent, spending.remaining], [-20, 120]);
      const next = await budgets.copyForward(b.id, budgetId, { carryRemaining: true });
      assert.equal(Number(next.amount), 220, "what came back can be spent next month");
    });

    it("gives no percentage against a month that was below zero", async () => {
      const b = await books();
      await b.add({ ...bought, date: "2026-10-01" });
      await b.add({ ...back, isRefund: true, category: "Shopping", date: "2026-11-02" });
      await b.add({ ...bought, date: "2026-12-02" });
      const { comparisons } = await getAnalytics(b.id, "custom", december);
      assert.equal(comparisons.expensesChange, null);
    });

    it("lists a refund with what it lowers", async () => {
      const b = await books();
      const { id } = await b.add({ ...back, isRefund: true, category: "Shopping" });
      const client = await b.add({ ...paidBack, isRefund: true, category: "Sales" });
      const listed = async (type: "income" | "expense") => (await ledger.list(b.id, { type })).map((row) => row.id);
      assert.deepEqual([await listed("expense"), await listed("income")], [[id], [client.id]]);
    });

    it("counts the money that arrived for a refund in dollars, and keeps what was entered", async () => {
      const b = await books();
      const { id } = await b.add({
        ...back, amount: 78.41, originalCurrency: "USD", originalAmount: 100, isRefund: true, category: "Shopping",
      });
      assert.deepEqual(totals(await b.report(december)), [0, -78.41, 78.41]);
      const row = (await ledger.getById(b.id, id))!;
      assert.deepEqual([row.type, row.isRefund, row.amount, row.originalCurrency, Number(row.originalAmount)], ["income", true, "78.41", "USD", 100]);
    });
  });

  describe("the mark", () => {
    it("can be put on a reconciled payment without moving the statement", async () => {
      const b = await books();
      const { id } = await b.add(back);
      assert.equal((await accounts.reconcile(b.id, b.bank.id, { statementDate: "2026-12-31", statementBalance: 1020 })).reconciled, true);
      await b.mark(id);
      const row = (await ledger.getById(b.id, id))!;
      assert.deepEqual([row.isRefund, row.category, row.status, row.type], [true, "Shopping", "reconciled", "income"]);
      assert.equal((await accounts.getById(b.id, b.bank.id)).currentBalance, 1020);
    });

    it("goes when the payment turns out to have moved the other way, and stays for any other edit", async () => {
      const b = await books();
      const { id } = await b.add({ ...back, isRefund: true, category: "Shopping" });
      const marked = async () => (await ledger.getById(b.id, id))!.isRefund;
      await ledger.update(b.id, id, { notes: "Too small", amount: 25 });
      assert.equal(await marked(), true);
      await ledger.update(b.id, id, { type: "expense" });
      assert.equal(await marked(), false);
    });

    it("is refused where it would mean nothing", async () => {
      const b = await books({ vat: "payments" });
      const gift = await b.add({ type: "giving", category: "Tithe", amount: 10, date: "2026-12-01" });
      await assert.rejects(b.mark(gift.id), /Giving cannot be marked as a refund/);
      await assert.rejects(b.add({ ...back, vatSettlement: true, isRefund: true }), /HMRC cannot be marked as a refund/);
      const hmrc = await b.add({ ...back, payee: "HMRC", vatSettlement: true });
      await assert.rejects(b.mark(hmrc.id), /HMRC cannot be marked as a refund/);
    });

    it("is refused on a payment that settles recurring money", async () => {
      const b = await books();
      const occurrences = createRecurringMoneyOccurrences(fixedClock("2026-12-15T12:00:00Z"));
      await recurring.create(b.id, { name: "Hosting", amount: 30, dayOfMonth: 5, category: "Hosting", startDate: "2026-12-01" });
      const [{ id: occurrenceId }] = (await occurrences.month(b.id, "2026-12-01")).occurrences;
      const { transactionId } = await occurrences.settle(b.id, { action: "mark-paid", occurrenceId });
      await assert.rejects(b.mark(transactionId, "Sales"), /settles Recurring money, so it is not a refund/);
      await occurrences.settle(b.id, { action: "unmatch", occurrenceId, transactionId });
      const refund = await b.add({ ...paidBack, amount: 30, isRefund: true, category: "Sales" });
      await assert.rejects(occurrences.settle(b.id, { action: "match", occurrenceId, transactionId: refund.id }), /marked as a refund/);
    });

    it("can be read but not changed by a viewer", async () => {
      const b = await books();
      await b.add(bought);
      const { id } = await b.add(back);
      const request = (method: string, body?: object, query = "") => new NextRequest(`http://localhost/api/transactions${query}`, {
        method, ...(body && { body: JSON.stringify(body) }), headers: { "x-forwarded-for": crypto.randomUUID() },
      });
      const patch = () => patchTransaction(request("PATCH", { isRefund: true, category: "Shopping" }), { params: Promise.resolve({ id }) });
      const ask = () => getSuggestion(request("GET", undefined, `/refund-suggestion?type=income&payee=Amazon&amount=20&date=2026-12-02&id=${id}`));
      actor = viewer;
      try {
        assert.equal((await patch()).status, 401);
        assert.equal((await postTransaction(request("POST", { ...back, isRefund: true }))).status, 401);
        assert.equal((await ledger.getById(b.id, id))!.isRefund, false);
        assert.equal((await (await ask()).json()).suggestion.category, "Shopping");
      } finally {
        actor = owner;
      }
      const saved = await patch();
      assert.equal(saved.status, 200);
      assert.equal((await saved.json()).transaction.is_refund, true);
      const made = await postTransaction(request("POST", { ...back, amount: 5, isRefund: true, category: "Shopping" }));
      assert.equal((await ledger.getById(b.id, (await made.json()).id))!.isRefund, true);
      const refused = await postTransaction(request("POST", { ...back, type: "giving", isRefund: true }));
      assert.deepEqual([refused.status, (await refused.json()).error], [400, "Giving cannot be marked as a refund"]);
    });
  });

  describe("with VAT", () => {
    for (const basis of ["payments", "invoices"] as const) {
      it(`moves VAT to the side it undoes and never changes what is owed, counting by ${basis}`, async () => {
        const b = await books({ vat: basis });
        await b.add({ ...bought, amount: 240, vatAmount: 40 });
        await b.add({ ...sale, vatAmount: 100 });
        const supplier = await b.add({ ...back, amount: 60, vatAmount: 10 });
        const client = await b.add({ ...paidBack, vatAmount: 20 });
        const owed = async () => [
          (await getVatPosition(b.id))!.owed, (await getVatByQuarter(b.id, "2026-12-24"))!.owed,
          (await listCounted(b.id, { from: quarter.startDate, to: quarter.endDate })).pieces.reduce((sum, piece) => sum + piece.owed, 0),
        ];
        const sides = async () => {
          const [{ sales_paid: sales, costs_paid: costs }] = (await getVatByQuarter(b.id, "2026-12-24"))!.quarters;
          return [Math.abs(sales), Math.abs(costs)];
        };
        assert.deepEqual([await owed(), await sides()], [[50, 50, 50], [110, 60]]);
        await b.mark(supplier.id);
        await b.mark(client.id, "Sales");
        assert.deepEqual([await owed(), await sides()], [[50, 50, 50], [80, 30]]);
        assert.deepEqual(totals(await b.report(quarter)), [400, 150, 250], "VAT stays out of Reports");
      });
    }

    it("counts a refund on a credit note once, marked or not", async () => {
      const b = await books({ vat: "invoices" });
      const { id: clientId } = await clients.create(b.id, { name: "Juno Cafe" });
      await b.add({ ...bought, amount: 240, vatAmount: 40, clientId });
      const received = await b.add({ ...sale, amount: 240, clientId });
      const invoice = {
        direction: "sent", party: "Juno Cafe", number: "1", issueDate: "2026-11-05", amount: 240, vatAmount: 40, clientId, paymentIds: [received.id],
      };
      const sent = await invoices.create(b.id, invoice);
      const refund = await b.add({ ...paidBack, clientId });
      await invoices.create(b.id, {
        ...invoice, number: "CN-1", creditsInvoiceId: sent, issueDate: "2026-12-04", amount: 120, vatAmount: 20, billedCostsAmount: 120, paymentIds: [refund.id],
      });
      const read = async () => {
        const [rollup] = await clients.listWithRollups(b.id);
        const statement = await clients.getStatementData(b.id, clientId);
        return { rollup, statement, owed: (await getVatByQuarter(b.id, "2026-12-24"))!.owed };
      };
      const before = await read();
      const { suggestion } = await (await getSuggestion(new NextRequest(
        `http://localhost/api/transactions/refund-suggestion?type=expense&payee=Juno&amount=120&date=2026-12-05&id=${refund.id}`,
      ))).json();
      assert.deepEqual([suggestion.category, /credit note/i.test(suggestion.reason)], ["Sales", true]);
      await b.mark(refund.id, "Sales");
      assert.deepEqual(await read(), before, "the client total and the VAT already knew");
      assert.deepEqual(totals(await b.report(december)), [-100, 0, -100]);
      await assert.rejects(b.mark(received.id), /so it is not a refund/);
      const other = await b.add({ ...back, isRefund: true, category: "Shopping" });
      await assert.rejects(invoices.match(b.id, sent, { paymentIds: [other.id] }), /marked as a refund, so it can only be on a credit note/);
    });
  });

  describe("undone after a mistake", () => {
    it("gives back the gross income and what was set aside from it", async () => {
      const b = await books();
      await createPlanVersion(b.id, {
        name: "Gross", incomeBasis: "gross", effectiveDate: "2026-10-01", buckets: [{ key: "tithe", name: "Tithe", basisPoints: 1000, isTithe: true }],
      });
      const { id } = await b.add({ ...sale, amount: 900, grossIncomeAmount: 1000 });
      assert.equal(await b.setAside(), 100);
      await b.mark(id);
      assert.equal(await b.setAside(), 0);
      await ledger.update(b.id, id, { isRefund: false, category: "Sales" });
      assert.equal(await b.setAside(), 100);
      assert.equal((await ledger.getById(b.id, id))!.grossIncomeAmount, "1000.00");
    });

    it("bills the client with the same VAT as before", async () => {
      const b = await books({ vat: "payments" });
      const { id: clientId } = await clients.create(b.id, { name: "Juno Cafe" });
      const { id } = await b.add({ ...bought, amount: 100, clientId, rebillVatMode: "plus", rebillVatRateBasisPoints: 2000 });
      const bill = async () => {
        const [{ charge, vat }] = (await clients.getStatementData(b.id, clientId)).rows;
        return [charge, vat];
      };
      assert.deepEqual(await bill(), [120, 20]);
      await b.mark(id, "Sales");
      assert.deepEqual(await bill(), [0, null]);
      await ledger.update(b.id, id, { isRefund: false, category: "Shopping" });
      assert.deepEqual(await bill(), [120, 20]);
      await assert.rejects(updateVatSettings(owner, b.id, { startDate: null }), /cannot be turned off/);
      await b.mark(id, "Sales");
      await updateVatSettings(owner, b.id, { startDate: null });
      await ledger.update(b.id, id, { isRefund: false, category: "Shopping" });
      assert.deepEqual(await bill(), [100, null], "no VAT comes back once VAT is off");
    });

    it("does not let the VAT kept on a refund change the client's margin", async () => {
      const b = await books({ vat: "payments" });
      const { id: clientId } = await clients.create(b.id, { name: "Juno Cafe" });
      await b.add({ ...sale, amount: 120, vatAmount: 20, clientId });
      const margin = async () => (await clients.listWithRollups(b.id))[0].margin;
      const withoutChoice = await b.add({ ...paidBack, amount: 100, clientId, isRefund: true, category: "Sales" });
      const expected = await margin();
      assert.equal(expected, 20);
      await ledger.remove(b.id, withoutChoice.id);
      const { id } = await b.add({ ...bought, amount: 100, clientId, rebillVatMode: "plus", rebillVatRateBasisPoints: 2000 });
      const before = await margin();
      assert.equal(before, 0, "both sides without VAT, as a cost billed with VAT");
      await b.mark(id, "Sales");
      assert.equal(await margin(), expected);
      await ledger.update(b.id, id, { isRefund: false, category: "Shopping" });
      assert.equal(await margin(), before);
    });

    it("never takes a payment off its invoice, even while invoices are hidden", async () => {
      const b = await books({ vat: "invoices" });
      const projectId = await projects.create(b.id, { name: "Menus" });
      const projectCostId = await projects.addCost(b.id, projectId, { group: "production", name: "Printing", plannedAmount: 200 });
      const payment = await b.add({ ...bought, amount: 120 });
      const invoice = {
        direction: "received", party: "Printer", number: "P1", issueDate: "2026-11-01", amount: 120, vatAmount: 20, projectId, projectCostId,
      };
      await invoices.create(b.id, { ...invoice, paymentIds: [payment.id] });
      const read = async () => [
        projects.summarise(await projects.get(b.id, projectId)), (await invoices.listForPayment(b.id, payment.id)).length,
        (await ledger.getById(b.id, payment.id))!.isRefund,
      ];
      const before = await read();
      await assert.rejects(b.mark(payment.id, "Sales"), /P1, so it is not a refund/);
      await updateVatSettings(owner, b.id, { startDate: "2026-10-01", basis: "payments" });
      await assert.rejects(b.mark(payment.id, "Sales"), /choose to count VAT by invoice date in VAT settings first/);
      await updateVatSettings(owner, b.id, { startDate: "2026-10-01", basis: "invoices" });
      assert.deepEqual(await read(), before);

      const open = await invoices.create(b.id, { ...invoice, number: "P2" });
      const refund = await b.add({ ...paidBack, isRefund: true, category: "Sales" });
      await assert.rejects(ledger.update(b.id, refund.id, { projectId, projectCostId, invoiceId: open }), /credit note/);
      await ledger.update(b.id, refund.id, { projectId, projectCostId });
      assert.equal((await ledger.getById(b.id, refund.id))!.projectId, projectId, "it can still join the project on its own");
    });
  });

  describe("for clients and projects", () => {
    it("does not bill a client for money paid back to them", async () => {
      const b = await books();
      const { id: clientId } = await clients.create(b.id, { name: "Juno Cafe" });
      await b.add({ ...bought, clientId });
      const { id } = await b.add({ ...paidBack, clientId });
      const owes = async () => (await clients.listWithRollups(b.id))[0].notYetRecovered;
      assert.equal(await owes(), 170);
      await b.mark(id, "Sales");
      assert.equal(await owes(), 50);
      const { rows } = await clients.getStatementData(b.id, clientId);
      assert.deepEqual(rows.map(({ date, charge }) => [date, charge]), [[bought.date, 50], [paidBack.date, 0]]);
    });

    it("leaves a project's profit as it was, and never takes a supplier's refund for the client paying", async () => {
      const b = await books();
      const projectId = await projects.create(b.id, { name: "Menus", product: { name: "Work", quantity: 1, unitPrice: 1000, vatMode: "none" } });
      const projectCostId = await projects.addCost(b.id, projectId, { group: "production", name: "Printing", plannedAmount: 200 });
      const place = { projectId, projectCostId };
      await b.add({ ...bought, amount: 200, ...place });
      const { id } = await b.add({ ...back, ...place });
      const summary = async () => projects.summarise(await projects.get(b.id, projectId));
      const before = await summary();
      await b.mark(id);
      assert.deepEqual(await summary(), before);
      await assert.rejects(b.add({ ...back, isRefund: true, projectId }), /Choose what this payment was for/);
    });
  });

  describe("in money set aside for giving", () => {
    it("follows the mark, and leaves a recorded gift alone", async () => {
      const b = await books();
      const plan = await applyChristianStewardshipPreset(b.id, "2026-10-01");
      await b.add(sale);
      assert.equal(await b.setAside(), 60);
      const { transactionId } = await recordReserveFulfillment(b.id, owner, {
        bucketId: plan.buckets.find(({ isTithe }) => isTithe)!.id, date: "2026-12-01", amountMinor: 4000,
      });
      const { id } = await b.add(back);
      assert.equal(await b.setAside(), 62, "money in counts as income until someone says it is a refund");
      const { set_aside: setAside } = await (await getSuggestion(new NextRequest(
        `http://localhost/api/transactions/refund-suggestion?type=income&payee=Amazon&amount=20&date=2026-12-02&id=${id}`,
      ))).json();
      assert.equal(setAside, 20, "over every bucket, not only the tithe");
      await b.mark(id);
      assert.equal(await b.setAside(), 60);
      const client = await b.add(paidBack);
      await b.mark(client.id, "Sales");
      assert.equal(await b.setAside(), 48);
      await ledger.update(b.id, client.id, { amount: 100 });
      assert.equal(await b.setAside(), 50);
      await createPlanVersion(b.id, {
        name: "More", effectiveDate: "2026-10-01", buckets: [{ key: "tithe", name: "Tithe", basisPoints: 2000, isTithe: true }],
      });
      assert.equal(await b.setAside(), 100, "a new plan covers what was paid back too");
      await ledger.remove(b.id, client.id);
      assert.equal(await b.setAside(), 120);
      const gift = (await ledger.getById(b.id, transactionId))!;
      assert.deepEqual([gift.amount, gift.type, gift.isRefund], ["40.00", "giving", false]);
    });

    it("leaves income from before the plan out of it", async () => {
      const b = await books();
      const client = await b.add(paidBack);
      const supplier = await b.add(back);
      await applyChristianStewardshipPreset(b.id, "2026-10-01");
      await b.mark(client.id, "Sales");
      await b.mark(supplier.id);
      const entries = await db.select().from(incomeAllocations).where(eq(incomeAllocations.workspaceId, b.id));
      assert.deepEqual(entries, []);
    });
  });

  describe("in a bank file", () => {
    const row = (lineNumber: number, { payee, ...rest }: typeof back | typeof paidBack) => ({
      ...rest, payee, lineNumber, category: "Uncategorized", notes: null, tags: [], externalId: `ref-${lineNumber}`,
    });

    it("suggests refunds, marks only what someone answers, and skips the file the next time", async () => {
      const b = await books();
      await b.add(bought);
      await b.add(sale);
      const rows = [row(2, back), row(3, paidBack), row(4, { ...back, amount: 21 })];
      const { refunds } = await ledger.reviewImport(b.id, b.bank.id, rows);
      assert.deepEqual(refunds?.map(({ lineNumber, category }) => [lineNumber, category]), [[2, "Shopping"], [3, "Sales"], [4, "Shopping"]]);
      const answers = { 2: { refundCategory: "Shopping" }, 3: { refundCategory: "Sales" } };
      const { importedIds } = await ledger.importRows(b.id, b.bank.id, rows, "GBP", answers);
      const saved = async () => (await db.select().from(transactions).where(eq(transactions.workspaceId, b.id)))
        .filter(({ id }) => importedIds.includes(id)).sort((one, other) => Number(one.amount) - Number(other.amount))
        .map(({ amount, type, isRefund, category }) => [Number(amount), type, isRefund, category]);
      const expected = [[20, "income", true, "Shopping"], [21, "income", false, "Uncategorized"], [120, "expense", true, "Sales"]];
      assert.deepEqual(await saved(), expected);
      const again = await ledger.reviewImport(b.id, b.bank.id, rows);
      assert.deepEqual([again.ready, again.refunds], [0, undefined]);
      assert.deepEqual((await ledger.importRows(b.id, b.bank.id, rows, "GBP")).importedIds, []);
      assert.deepEqual(await saved(), expected);
    });

    it("refuses a refund that is also a transfer", async () => {
      const b = await books();
      await assert.rejects(ledger.importRows(b.id, b.bank.id, [row(2, back)], "GBP", { 2: { refundCategory: "Shopping", transferAccountId: "x" } }));
    });
  });

  it("goes with the statement and the workspace export", async () => {
    const b = await books();
    await b.add(bought);
    const plain = statementCsv((await getTransactionStatement(b.id, quarter))!);
    assert.equal(plain.includes("is_refund"), false, "a statement without refunds keeps its columns");
    const { id } = await b.add({ ...back, isRefund: true, category: "Shopping" });
    const [header, ...rows] = statementCsv((await getTransactionStatement(b.id, quarter))!).trim().split("\r\n");
    assert.ok(header.endsWith(",is_refund"));
    const line = rows.find((text) => text.includes(id))!;
    assert.ok(line.includes('"incoming"') && line.includes('"20.00"') && line.endsWith('"true"'), line);
    const { data } = await createWorkspaceExport(b.id);
    assert.deepEqual((data.transactions as { isRefund: boolean }[]).map(({ isRefund }) => isRefund).sort(), [false, true]);
  });
});
