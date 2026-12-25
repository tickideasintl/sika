import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { DELETE as deleteInvoice, PATCH as patchInvoice } from "@/app/api/invoices/[id]/route";
import { POST as postMatch } from "@/app/api/invoices/[id]/payments/route";
import { DELETE as deleteMatch, PATCH as patchMatch } from "@/app/api/invoices/[id]/payments/[transactionId]/route";
import { GET as getInvoices, POST as postInvoice } from "@/app/api/invoices/route";
import { GET as getCandidates } from "@/app/api/invoices/payments/route";
import { GET as getPaymentInvoices } from "@/app/api/transactions/[id]/invoices/route";
import { PATCH as patchTransaction } from "@/app/api/transactions/[id]/route";
import { POST as postTransaction } from "@/app/api/transactions/route";
import { GET as getCounted } from "@/app/api/vat/counted/route";
import { GET as getVat } from "@/app/api/vat/route";
import { PATCH as patchVat, PUT as putVat } from "@/app/api/workspaces/[id]/vat/route";
import { db } from "@/db/client";
import { invoicePayments, invoices as invoiceRows, transactions, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { createRecurringMoneyOccurrences, fixedClock, recurringMoneyOccurrenceId } from "@/lib/recurring-money-occurrences";
import { exampleProjects } from "@/lib/project-examples.fixture";
import type { ApiVatPosition } from "@/types";
import { getAnalytics } from "./analytics";
import * as budgets from "./budgets";
import * as clients from "./clients";
import * as accounts from "./financial-accounts";
import * as invoices from "./invoices";
import { getNetWorthSummary } from "./net-worth";
import { listParts } from "./payment-parts";
import { saveExampleProject } from "./project-examples.fixture";
import * as projects from "./projects";
import * as recurring from "./recurring-outgoings";
import { applyChristianStewardshipPreset, getReserveSummary } from "./stewardship-allocations";
import * as ledger from "./transactions";
import { changeToTransfer, getTransferOptions } from "./transfer-matching";
import { chooseVatBasis, getVatPosition, updateVatSettings } from "./vat";
import { getVatByQuarter, listCounted } from "./vat-by-quarter";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const TODAY = "2026-12-24";
const received = { type: "income" as const, category: "Sales", payee: "Brightwater Hotels" };
const paid = { type: "expense" as const, category: "Costs", payee: "Crown Test Labs" };
const sent = {
  direction: "sent", party: "Brightwater Hotels", number: "1042", issueDate: "2026-11-10", amount: 14400, vatAmount: 2400,
};
const bill = {
  direction: "received", party: "Crown Test Labs", number: "CTL-8831", issueDate: "2026-12-14", amount: 420, vatAmount: 70,
};

describe("invoices", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let current: string;

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, editor, viewer].map((id) => (
      { id, name: "Person", email: `invoices-${id}@example.com` }
    )));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": current }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });
  after(async () => {
    mock.restoreAll();
    for (const id of [owner, editor, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  async function books({
    basis = "invoices" as "invoices" | "payments" | null, startDate = "2026-07-01", openingBalance = 0,
  } = {}) {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    await db.insert(workspaceMemberships).values([
      { workspaceId: id, userId: editor, role: "editor" },
      { workspaceId: id, userId: viewer, role: "viewer" },
    ]);
    await updateVatSettings(owner, id, { startDate, openingBalance, basis });
    current = id;
    actor = owner;
    return id;
  }
  const position = async (w: string, today = TODAY): Promise<ApiVatPosition> => {
    const vat = await getVatByQuarter(w, today);
    assert.ok(vat);
    return vat;
  };
  const owed = async (w: string) => (await position(w)).owed;
  const quarters = async (w: string, today = TODAY) => (await position(w, today)).quarters.map((quarter) => quarter.owed);
  const vatOf = async (w: string, id: string) => {
    const row = await ledger.getById(w, id);
    return row!.vatAmount === null ? null : Number(row!.vatAmount);
  };
  const find = async (w: string, id: string) => {
    const invoice = (await invoices.list(w)).invoices.find((row) => row.id === id);
    assert.ok(invoice);
    return invoice;
  };
  /** The project, cost and client that each part of a payment counts for. */
  const countsFor = async (w: string, id: string) =>
    (await listParts(w, id)).map((part) => [part.project_name, part.cost_name, part.client_name, part.amount]);
  const matched = async (w: string, id: string) => (await find(w, id)).payments.map((row) => row.matched);
  const refuses = (work: Promise<unknown>, message: RegExp) => assert.rejects(work, message);

  /** The books in section 6 of the design, before any invoice. */
  async function example(basis: "invoices" | "payments" | null = null) {
    const w = await books({ basis, openingBalance: 448 });
    await applyChristianStewardshipPreset(w, "2026-07-01");
    const bank = await accounts.create(w, {
      name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 10_000, openingDate: "2026-06-30",
    });
    await budgets.create(w, {
      category: "Project costs", type: "expense", amount: 12_000, period: "quarterly", startDate: "2026-10-01", endDate: "2026-12-31",
    } as never);
    for (const project of Object.values(exampleProjects())) await saveExampleProject(w, project);
    for (const [amount, date] of [[448, "2026-08-05"], [792, "2026-11-05"]] as const) {
      await ledger.create(w, { type: "expense", category: "VAT", payee: "HMRC", amount, date, vatSettlement: true });
    }
    await db.update(transactions).set({ accountId: bank.id }).where(eq(transactions.workspaceId, w));
    const hdmi = (await projects.list(w)).find(({ name }) => name === "HDMI TV stick")!;
    const deposit = hdmi.payments.find(({ type }) => type === "income")!;
    const testing = hdmi.costs.find(({ name }) => name === "Safety testing")!;
    return { w, bank, hdmi, deposit, testing };
  }

  /** Every money figure a person can see, apart from the VAT page and the invoices. */
  const figures = async (w: string) => JSON.parse(JSON.stringify({
    reports: await getAnalytics(w, "custom", { startDate: "2026-07-01", endDate: "2026-12-31" }),
    giving: await getReserveSummary(w),
    budgets: await budgets.getWithSpending(w),
    clients: await clients.listWithRollups(w),
    netWorth: await getNetWorthSummary(w),
    accounts: (await accounts.list(w)).map((account) => account.currentBalance),
    projects: (await projects.list(w)).map(projects.summarise),
    vatByPayment: (await getVatPosition(w))!.owed,
    ledger: (await ledger.list(w)).map(({ updatedAt: _, ...row }) => row),
  }));

  describe("the worked example", () => {
    it("gives every figure in the design, and moves nothing outside the VAT page", async () => {
      const { w, hdmi, deposit, testing } = await example();
      const before = await figures(w);
      assert.equal(projects.summarise(await projects.get(w, hdmi.id)).expected_profit, 3175.6);
      assert.equal(await owed(w), 598.4);
      assert.deepEqual(await quarters(w), [792, 598.4]);

      const answered = await patchVat(
        new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ basis: "invoices" }) }),
        { params: Promise.resolve({ id: w }) },
      );
      assert.equal(answered.status, 200);
      const { basis, ...chosen } = await position(w);
      assert.equal(basis, "invoices");
      assert.equal(chosen.owed, 598.4);
      assert.deepEqual(chosen.projects, { to_receive: 3026, to_reclaim: 1354 }, "as it was by payment");

      const id = await invoices.create(w, { ...sent, projectId: hdmi.id });
      assert.equal(await owed(w), 2998.4);
      const [warning, ...others] = (await invoices.list(w)).double_counts;
      assert.deepEqual(others, []);
      assert.deepEqual(warning, {
        invoice_id: id, vat: 960, payments: 1, amount: 5760, payee: "Brightwater Hotels", date: "2026-11-12",
      });

      await invoices.match(w, id, { paymentIds: [deposit.id] });
      assert.equal(await owed(w), 2038.4);
      assert.deepEqual((await invoices.list(w)).double_counts, []);

      await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      const after = await position(w);
      assert.equal(after.owed, 1968.4);
      assert.equal(after.awaiting_payment, 1440);
      assert.deepEqual(after.projects, { to_receive: 1586, to_reclaim: 1284 });
      assert.deepEqual(after.quarters, [
        {
          start: "2026-07-01", end: "2026-09-30", due: "2026-11-07", owed: 792,
          sales_invoiced: 0, sales_paid: 988, costs_invoiced: 0, costs_paid: 196,
        },
        {
          start: "2026-10-01", end: "2026-12-31", due: "2027-02-07", owed: 1968.4,
          sales_invoiced: 2400, sales_paid: 1016, costs_invoiced: 70, costs_paid: 1377.6,
        },
      ]);
      assert.deepEqual([after.opening, after.paid_to_hmrc, after.received_from_hmrc], [448, 1240, 0]);
      assert.deepEqual(await figures(w), before);

      await ledger.create(w, { ...received, amount: 2400, date: "2026-12-22", projectId: hdmi.id, invoiceId: id });
      assert.equal(await owed(w), 1968.4);
      const project = projects.summarise(await projects.get(w, hdmi.id));
      assert.deepEqual([project.expected_profit, project.client_to_pay_with_vat], [3175.6, 6240]);
    });

    it("lists what counts in a quarter, and every piece adds up to it", async () => {
      const { w, hdmi, deposit, testing } = await example("invoices");
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      const { pieces, count } = await listCounted(w, { from: "2026-10-01", to: "2026-12-31" });
      assert.equal(count, pieces.length);
      assert.equal(Math.round(pieces.reduce((sum, piece) => sum + piece.owed * 100, 0)), 196840);
      assert.deepEqual(pieces[0], {
        date: "2026-12-14", owed: -70, source: "invoice", name: "Crown Test Labs", invoice_id: pieces[0].invoice_id,
        invoice_number: "CTL-8831", is_refund: false, other_day: false,
      });
      assert.equal(pieces.find((piece) => piece.invoice_id === id)?.owed, 2400);
      assert.equal(pieces.some((piece) => piece.source === "payment" && piece.name === "Brightwater Hotels"), false);
    });

    it("keeps today's figures and hides invoices for the Cash Accounting Scheme", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      const before = await figures(w);
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "payments" });
      assert.equal(await owed(w), 598.4);
      assert.equal((await position(w)).awaiting_payment, 0);
      assert.deepEqual(await invoices.list(w), { vat: null, invoices: [], double_counts: [] });
      assert.deepEqual(await invoices.listForPayment(w, deposit.id), []);
      assert.deepEqual(
        await invoices.listPayments(w, { direction: "sent", projectId: hdmi.id, projectCostId: null, party: "", search: "" }), [],
      );
      await refuses(invoices.create(w, { ...sent, number: "2" }), /Choose to count VAT by invoice date in VAT settings/);
      await refuses(
        ledger.create(w, { ...received, amount: 12, date: TODAY, invoiceId: "x" }),
        /Choose to count VAT by invoice date in VAT settings/,
      );
      assert.deepEqual(await figures(w), before);
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "invoices" });
      assert.equal(await owed(w), 2038.4, "switching deletes nothing");
    });
  });

  describe("when VAT counts", () => {
    it("splits a deposit in one quarter from its invoice in the next", async () => {
      const w = await books({ startDate: "2026-10-01" });
      const deposit = await ledger.create(w, { ...received, amount: 5760, vatAmount: 960, date: "2026-11-12" });
      await invoices.create(w, { ...sent, issueDate: "2027-01-08", paymentIds: [deposit.id] });
      assert.deepEqual(await quarters(w, "2027-01-20"), [960, 1440]);
      const { pieces } = await listCounted(w, { from: "2026-10-01", to: "2026-12-31" });
      assert.deepEqual(pieces.map(({ source, owed: vat, invoice_number }) => [source, vat, invoice_number]), [["early", 960, "1042"]]);
    });

    it("leaves an unpaid invoice from before the start date to the opening amount, and its payment too", async () => {
      const w = await books({ startDate: "2026-10-01", openingBalance: 1240 });
      const late = await ledger.create(w, { ...received, amount: 7440, vatAmount: 1240, date: "2026-10-15" });
      assert.equal(await owed(w), 2480, "counted twice");
      const id = await invoices.create(w, { ...sent, number: "1031", issueDate: "2026-09-20", amount: 7440, vatAmount: 1240 });
      assert.equal(await owed(w), 2480);
      assert.equal((await invoices.list(w)).double_counts[0].vat, 1240);
      await invoices.match(w, id, { paymentIds: [late.id] });
      assert.equal(await owed(w), 1240);
      assert.deepEqual(await quarters(w), [0]);
    });

    it("counts on another day when asked", async () => {
      const w = await books({ startDate: "2026-10-01" });
      await invoices.create(w, { ...sent, issueDate: "2027-01-20", vatDate: "2026-12-18" });
      assert.deepEqual(await quarters(w, "2027-01-20"), [2400, 0]);
      const { pieces: [piece] } = await listCounted(w, { from: "2026-12-01", to: "2026-12-31" });
      assert.equal(piece.other_day, true);
    });

    it("follows the months the quarters end in", async () => {
      const w = await books({ startDate: "2026-11-01" });
      assert.deepEqual((await position(w)).quarters.map(({ start, end }) => [start, end]), [["2026-11-01", "2027-01-31"]]);
      await updateVatSettings(owner, w, { startDate: "2026-11-01", quarterEnds: 0 });
      assert.deepEqual(
        (await position(w)).quarters.map(({ start, end, due }) => [start, end, due]),
        [["2026-11-01", "2026-12-31", "2027-02-07"]],
      );
    });
  });

  describe("matching", () => {
    it("adds part payments up to the penny, in whatever order they are matched or moved", async () => {
      const w = await books();
      const parts: { id: string }[] = [];
      for (const [amount, date] of [[33.33, "2026-11-01"], [33.33, "2026-11-02"], [33.34, "2026-11-03"]] as const) {
        parts.push(await ledger.create(w, { ...received, amount, date }));
      }
      const id = await invoices.create(w, { ...sent, amount: 100, vatAmount: 16.67 });
      for (const index of [2, 0, 1]) await invoices.match(w, id, { paymentIds: [parts[index].id] });
      const vat = async () => Promise.all(parts.map((part) => vatOf(w, part.id)));
      assert.deepEqual(await vat(), [5.56, 5.55, 5.56]);
      assert.equal(await owed(w), 16.67);
      await ledger.update(w, parts[0].id, { date: "2026-11-09" });
      assert.deepEqual(await vat(), [5.56, 5.56, 5.55], "the last one takes the rounding");
      assert.equal(await owed(w), 16.67);
      await ledger.remove(w, parts[1].id);
      assert.deepEqual([await vatOf(w, parts[0].id), await vatOf(w, parts[2].id)], [5.55, 5.56]);
      assert.equal(await owed(w), 16.67);
      assert.deepEqual(await matched(w, id), [33.34, 33.33]);
    });

    it("lets one payment cover several invoices, and lists only the rest to check", async () => {
      const w = await books();
      const one = await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200 });
      const two = await invoices.create(w, { ...sent, number: "1043", amount: 1800, vatAmount: 300 });
      const three = await invoices.create(w, { ...sent, number: "1044", amount: 600, vatAmount: 100 });
      const big = await ledger.create(w, { ...received, amount: 3600, date: "2026-12-20" });
      assert.equal((await position(w)).unchecked[0].invoice?.number, "1042");
      await invoices.match(w, one, { paymentIds: [big.id] });
      await invoices.match(w, two, { paymentIds: [big.id] });
      const { unchecked } = await position(w);
      assert.deepEqual(
        unchecked.map(({ id, vat_amount, invoiced_amount, invoiced_vat }) => [id, vat_amount, invoiced_amount, invoiced_vat]),
        [[big.id, null, 3000, 500]],
      );
      assert.equal(await owed(w), 600);
      assert.deepEqual((await invoices.listForPayment(w, big.id)).map(({ number, amount }) => [number, amount]), [["1042", 1200], ["1043", 1800]]);
      await invoices.match(w, three, { paymentIds: [big.id] });
      assert.equal(await vatOf(w, big.id), 600);
      assert.equal((await position(w)).unchecked_count, 0);
      await refuses(
        invoices.create(w, { ...sent, number: "1045", paymentIds: [big.id] }),
        /£3,600\.00 on 20 December 2026 is already on invoices 1042, 1043 and 1044$/,
      );
    });

    it("counts the rest of a payment bigger than its invoice", async () => {
      const w = await books();
      const big = await ledger.create(w, { ...received, amount: 3600, vatAmount: 600, date: "2026-12-20" });
      await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200, paymentIds: [big.id] });
      assert.equal(await owed(w), 600);
      assert.equal(await vatOf(w, big.id), 600);
    });

    it("never matches more than the payment or the invoice", async () => {
      const w = await books();
      const id = await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200 });
      const first = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-01" });
      const second = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-02" });
      const third = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-03" });
      await invoices.match(w, id, { paymentIds: [second.id, first.id] });
      assert.deepEqual(await matched(w, id), [1000, 200]);
      await refuses(invoices.match(w, id, { paymentIds: [third.id] }), /Invoice 1042 has nothing left to pay/);
      await refuses(invoices.match(w, id, { paymentIds: [first.id] }), /already on invoice 1042/);
    });

    it("leaves a transfer fee out", async () => {
      const w = await books();
      const wise = await ledger.create(w, {
        ...paid, amount: 422, feeAmount: 2, originalCurrency: "EUR", originalAmount: 480, date: "2026-12-15",
      });
      const id = await invoices.create(w, { ...bill, paymentIds: [wise.id] });
      assert.deepEqual(await matched(w, id), [420]);
      assert.equal(await vatOf(w, wise.id), 70);
      assert.equal(await owed(w), -70);
      assert.equal((await position(w)).unchecked_count, 0);
    });

    it("puts a payment with no project on the invoice's, and works on reconciled ones", async () => {
      const { w, bank, hdmi, testing } = await example("invoices");
      const client = await clients.create(w, { name: "Someone else" });
      const loose = await ledger.create(w, { ...received, clientId: client.id, amount: 2400, date: "2026-12-22", accountId: bank.id });
      const cost = await ledger.create(w, { ...paid, amount: 420, date: "2026-12-16", accountId: bank.id });
      const { currentBalance } = await accounts.getById(w, bank.id);
      assert.equal((await accounts.reconcile(w, bank.id, { statementDate: "2026-12-23", statementBalance: currentBalance })).reconciled, true);
      await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [loose.id] });
      await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id, paymentIds: [cost.id] });
      const [income, expense] = [await ledger.getById(w, loose.id), await ledger.getById(w, cost.id)];
      assert.deepEqual(
        [await countsFor(w, loose.id), income!.vatAmount, income!.status],
        [[["HDMI TV stick", null, null, 2400]], "400.00", "reconciled"],
      );
      assert.deepEqual([await countsFor(w, cost.id), expense!.vatAmount], [[["HDMI TV stick", "Safety testing", null, 420]], "70.00"]);
      assert.equal((await clients.getWithRollup(w, client.id)).received, 0, "none of it counts for the client on the payment");
      assert.equal((await accounts.getById(w, bank.id)).currentBalance, currentBalance);
    });

    it("takes the VAT it fills in out of Reports and tithing, like checking it does", async () => {
      const w = await books();
      await applyChristianStewardshipPreset(w, "2026-07-01");
      const range = { startDate: "2026-12-01", endDate: "2026-12-31" };
      const reserved = async () => (await getReserveSummary(w)).find(({ bucket }) => bucket.key === "tithe")!.reservedMinor;
      const open = await ledger.create(w, { ...received, amount: 2400, date: "2026-12-22" });
      assert.deepEqual([(await getAnalytics(w, "custom", range)).totalIncome, await reserved()], [2400, 24000]);
      const id = await invoices.create(w, { ...sent, paymentIds: [open.id] });
      assert.deepEqual([(await getAnalytics(w, "custom", range)).totalIncome, await reserved()], [2000, 20000]);
      await ledger.create(w, { ...received, amount: 1200, date: "2026-12-23", invoiceId: id });
      assert.equal(await reserved(), 30000);
      await invoices.update(w, id, { ...sent, vatAmount: 0 });
      assert.deepEqual([(await getAnalytics(w, "custom", range)).totalIncome, await reserved()], [3600, 36000]);
    });

    it("moves net worth only when it fills in a payment's VAT", async () => {
      const { w, bank, hdmi, deposit, testing } = await example("invoices");
      const open = await ledger.create(w, { ...received, amount: 2400, date: "2026-12-22", accountId: bank.id });
      const read = async () => {
        const { netWorth, vat } = await getNetWorthSummary(w);
        return { netWorth, owed: vat!.owed };
      };
      const before = await read();
      assert.equal(before.owed, 598.4, "by payment");

      const id = await invoices.create(w, { ...sent, projectId: hdmi.id });
      await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      const extra = await invoices.create(w, { ...sent, number: "1043" });
      assert.deepEqual(await read(), before, "recording invoices");
      await invoices.match(w, id, { paymentIds: [deposit.id] });
      assert.deepEqual(await read(), before, "matching a payment whose VAT was already checked");
      await invoices.update(w, extra, { ...sent, number: "1043", amount: 1200, vatAmount: 200 });
      await invoices.remove(w, extra);
      assert.deepEqual(await read(), before, "changing and deleting an unpaid invoice");

      await invoices.match(w, id, { paymentIds: [open.id] });
      assert.deepEqual(await read(), { netWorth: before.netWorth - 400, owed: 998.4 }, "filling in £400 nobody had checked");
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "payments" });
      assert.deepEqual(await read(), { netWorth: before.netWorth - 400, owed: 998.4 }, "the choice itself changes nothing");
    });

    it("lets only one of two people match the same payment", async () => {
      const w = await books();
      const one = await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200 });
      const two = await invoices.create(w, { ...sent, number: "1043", amount: 1200, vatAmount: 200 });
      for (let round = 0; round < 5; round += 1) {
        const payment = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-20" });
        const results = await Promise.allSettled([one, two, one].map((id) => invoices.match(w, id, { paymentIds: [payment.id] })));
        assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
        for (const result of results) {
          if (result.status === "rejected") assert.match(result.reason.message, /is already on invoice 104[23]$/);
        }
        const rows = await db.select().from(invoicePayments).where(eq(invoicePayments.transactionId, payment.id));
        assert.deepEqual(rows.map(({ amount }) => amount), ["1000.00"]);
        await ledger.remove(w, payment.id);
      }
      const payments = await Promise.all([1, 2, 3].map(() => ledger.create(w, { ...received, amount: 1000, date: "2026-12-20" })));
      await Promise.allSettled(payments.map(({ id }) => invoices.match(w, one, { paymentIds: [id] })));
      assert.equal((await matched(w, one)).reduce((sum, amount) => sum + amount, 0), 1200, "an invoice cannot be overfilled either");
    });

    it("offers payments on the same project and cost, or with the same name, and finds others", async () => {
      const { w, hdmi, deposit, testing } = await example("invoices");
      const same = await ledger.create(w, { ...received, payee: " brightwater HOTELS", amount: 2400, date: "2026-12-22" });
      const other = await ledger.create(w, { ...received, payee: "BWH LTD", amount: 10, date: "2026-12-22" });
      await ledger.create(w, { ...received, payee: "HMRC", amount: 10, date: "2026-12-22", vatSettlement: true });
      const look = async (input: object) => (await invoices.listPayments(w, {
        direction: "sent", projectId: hdmi.id, projectCostId: null, party: "Brightwater Hotels", search: "", ...input,
      })).map(({ id }) => id);
      assert.deepEqual(await look({}), [same.id, deposit.id]);
      assert.deepEqual(await look({ projectId: null }), [same.id]);
      assert.deepEqual(await look({ search: "bwh" }), [other.id]);
      assert.deepEqual(await look({ search: "HMRC" }), []);
      assert.deepEqual(await look({ direction: "received", projectCostId: testing.id, party: "Crown Test Labs" }), []);
      await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      assert.deepEqual(await look({}), [same.id]);
      const suggested = (await position(w)).unchecked.map(({ id, invoice }) => [id, invoice?.number]);
      assert.deepEqual(suggested.sort(), [[same.id, "1042"], [other.id, undefined]].sort());
    });

    it("warns about a payment on no project only when it is for exactly what is left", async () => {
      const w = await books();
      await ledger.create(w, { ...received, amount: 100, vatAmount: 16.67, date: "2026-12-01" });
      await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200 });
      assert.deepEqual((await invoices.list(w)).double_counts, []);
      await ledger.create(w, { ...received, amount: 1200, vatAmount: 200, date: "2026-12-02" });
      assert.equal((await invoices.list(w)).double_counts[0].vat, 200);
    });
  });

  describe("what is refused", () => {
    it("keeps workspaces apart", async () => {
      const mine = await example("invoices");
      const invoice = await invoices.create(mine.w, { ...sent, projectId: mine.hdmi.id });
      const client = await clients.create(mine.w, { name: "Mine" });
      const theirs = await books();
      const own = await invoices.create(theirs, { ...sent });
      const payment = await ledger.create(theirs, { ...received, amount: 12, date: TODAY });
      const gone = /not found or unauthorized/;
      await refuses(invoices.create(theirs, { ...sent, number: "2", projectId: mine.hdmi.id }), gone);
      await refuses(invoices.create(theirs, { ...sent, number: "2", clientId: client.id }), /not found/);
      await refuses(invoices.create(theirs, { ...sent, number: "2", creditsInvoiceId: invoice }), gone);
      await refuses(invoices.create(theirs, { ...sent, number: "2", paymentIds: [mine.deposit.id] }), gone);
      await refuses(invoices.match(theirs, own, { paymentIds: [mine.deposit.id] }), gone);
      await refuses(invoices.match(theirs, invoice, { paymentIds: [payment.id] }), gone);
      await refuses(invoices.update(theirs, invoice, sent), gone);
      await refuses(invoices.remove(theirs, invoice), gone);
      await refuses(ledger.create(theirs, { ...received, amount: 12, date: TODAY, invoiceId: invoice }), gone);
      await invoices.match(mine.w, invoice, { paymentIds: [mine.deposit.id] });
      await refuses(invoices.unmatch(theirs, invoice, mine.deposit.id), gone);
      assert.deepEqual((await invoices.list(theirs)).invoices.map(({ id }) => id), [own]);
      assert.deepEqual(await invoices.listForPayment(theirs, mine.deposit.id), []);
      assert.deepEqual(await matched(mine.w, invoice), [5760]);
    });

    it("lets viewers read and nothing else", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      current = w;
      const json = (method: string, body?: object) => new NextRequest("http://localhost/api", {
        method, ...(body && { body: JSON.stringify(body) }), headers: { "x-forwarded-for": crypto.randomUUID() },
      });
      const params = <Params extends object>(value: Params) => ({ params: Promise.resolve(value) });
      const made = await postInvoice(json("POST", { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] }));
      assert.equal(made.status, 201);
      const { id } = await made.json();

      const writes = {
        record: () => postInvoice(json("POST", { ...sent, number: "2" })),
        change: () => patchInvoice(json("PATCH", { ...sent, number: "3" }), params({ id })),
        unmatch: () => deleteMatch(json("DELETE"), params({ id, transactionId: deposit.id })),
        match: () => postMatch(json("POST", { paymentIds: [deposit.id] }), params({ id })),
        pay: () => postTransaction(json("POST", { ...received, amount: 5, date: TODAY, invoiceId: id })),
        join: () => patchTransaction(json("PATCH", { invoiceId: id }), params({ id: deposit.id })),
        remove: () => deleteInvoice(json("DELETE"), params({ id })),
      };
      actor = viewer;
      const kept = await figures(w);
      for (const [name, write] of Object.entries(writes)) assert.equal((await write()).status, 401, name);
      for (const read of [
        () => getInvoices(),
        () => getVat(new NextRequest(`http://localhost/api/vat?today=${TODAY}`)),
        () => getCounted(new NextRequest("http://localhost/api/vat/counted?from=2026-10-01&to=2026-12-31")),
        () => getCandidates(new NextRequest(`http://localhost/api/invoices/payments?direction=sent&party=x&projectId=${hdmi.id}`)),
        () => getPaymentInvoices(json("GET"), params({ id: deposit.id })),
      ]) assert.equal((await read()).status, 200);
      assert.deepEqual(await figures(w), kept);

      const choose = (body: object) => patchVat(json("PATCH", body), params({ id: w }));
      for (const person of [viewer, editor]) {
        actor = person;
        assert.equal((await choose({ basis: "payments" })).status, 404, "only the owner says how VAT is counted");
        assert.equal((await putVat(json("PUT", { startDate: "2026-07-01", basis: "payments" }), params({ id: w }))).status, 404);
      }
      actor = editor;
      for (const [name, write] of Object.entries(writes)) {
        assert.ok([200, 201, 400].includes((await write()).status), name);
      }
      assert.equal((await invoices.list(w)).invoices.some((row) => row.id === id), false);
      actor = owner;
      assert.equal((await choose({ basis: "sometimes" })).status, 400);
    });

    it("checks where an invoice belongs", async () => {
      const { w, hdmi, testing } = await example("invoices");
      const others = (await projects.list(w)).find(({ name }) => name === "CDN supply")!;
      const importVat = hdmi.costs.find(({ name }) => name === "Import duty and VAT")!;
      const client = await clients.create(w, { name: "Direct" });
      const on = { ...bill, projectId: hdmi.id };
      await refuses(invoices.create(w, { ...on, projectCostId: others.costs[0].id }), /Cost not found/);
      await refuses(invoices.create(w, { ...bill, projectCostId: testing.id }), /Choose the project this cost belongs to/);
      await refuses(invoices.create(w, on), /Choose what this invoice is for on the project/);
      await refuses(invoices.create(w, { ...on, projectCostId: importVat.id }), /Import VAT does not go on an invoice/);
      await refuses(invoices.create(w, { ...sent, projectId: hdmi.id, projectCostId: testing.id }), /Only an invoice you received/);
      await refuses(invoices.create(w, { ...bill, clientId: client.id }), /Only an invoice you sent can have a client/);
      await refuses(invoices.create(w, { ...sent, projectId: hdmi.id, clientId: client.id }), /takes its client from the project/);
      const id = await invoices.create(w, { ...sent, party: "Direct", clientId: client.id });
      assert.equal((await find(w, id)).client_id, client.id);
      await clients.remove(w, client.id);
      assert.deepEqual([(await find(w, id)).client_id, (await find(w, id)).party], [null, "Direct"]);
    });

    it("checks the amounts, dates and number", async () => {
      const w = await books();
      await refuses(invoices.create(w, { ...sent, amount: 0, vatAmount: 0 }), /above zero/);
      await refuses(invoices.create(w, { ...sent, amount: 10, vatAmount: 10.01 }), /VAT cannot be more than the total/);
      await refuses(invoices.create(w, { ...sent, vatAmount: -1 }), /VAT cannot be below zero/);
      await refuses(invoices.create(w, { ...sent, amount: 10.001, vatAmount: 0 }), /2 decimal places/);
      await refuses(invoices.create(w, { ...sent, issueDate: "2026-02-30" }), /not a valid calendar date/);
      await refuses(invoices.create(w, { ...sent, party: " " }), /name is required/);
      await invoices.create(w, { ...sent, number: "INV-1" });
      await refuses(invoices.create(w, { ...sent, number: " inv-1 ", party: "Another" }), /already recorded this invoice/);
      await invoices.create(w, { ...bill, number: "INV-1" });
      await refuses(invoices.create(w, { ...bill, number: "inv-1", party: "CROWN TEST LABS" }), /already recorded this invoice/);
      const other = await invoices.create(w, { ...bill, number: "INV-1", party: "Harrow Devices" });
      await refuses(invoices.update(w, other, { ...bill, number: "INV-1" }), /already recorded this invoice/);
      await invoices.update(w, other, { ...bill, number: "INV-1", party: "Harrow Devices", amount: 10, vatAmount: 0 });
      const race = await Promise.allSettled([1, 2, 3].map(() => invoices.create(w, { ...sent, number: "R1" })));
      assert.equal(race.filter(({ status }) => status === "fulfilled").length, 1);
    });

    it("takes money the right way only", async () => {
      const w = await books();
      const [income, expense, gift, hmrc] = [
        await ledger.create(w, { ...received, amount: 12, date: TODAY }),
        await ledger.create(w, { ...paid, amount: 12, date: TODAY }),
        await ledger.create(w, { type: "giving", category: "Tithes", amount: 12, date: TODAY }),
        await ledger.create(w, { ...received, amount: 12, date: TODAY, vatSettlement: true }),
      ];
      for (const payment of [expense, gift]) {
        await refuses(invoices.create(w, { ...sent, paymentIds: [payment.id] }), /takes money you received/);
      }
      await refuses(invoices.create(w, { ...bill, paymentIds: [income.id] }), /takes money you paid/);
      await refuses(invoices.create(w, { ...sent, paymentIds: [hmrc.id] }), /is to or from HMRC/);
      assert.deepEqual((await invoices.list(w)).invoices, [], "a refused match records nothing");
    });

    it("keeps credit notes within their invoice, with refunds going the other way", async () => {
      const w = await books();
      const id = await invoices.create(w, { ...sent });
      const full = await ledger.create(w, { ...received, amount: 14400, date: "2026-12-01", invoiceId: id });
      const credit = { ...sent, number: "CN-7", creditsInvoiceId: id, issueDate: "2026-12-20", amount: 1440, vatAmount: 240 };
      const note = await invoices.create(w, { ...credit, party: "ignored", direction: "received" });
      assert.deepEqual([(await find(w, note)).party, (await find(w, note)).direction], ["Brightwater Hotels", "sent"]);
      assert.equal(await owed(w), 2160);
      await refuses(invoices.create(w, { ...credit, number: "CN-8", amount: 12960.01 }), /most left to credit is £12,960\.00/);
      await refuses(invoices.update(w, note, { ...credit, amount: 14400.01 }), /most left to credit is £14,400\.00/);
      await refuses(invoices.create(w, { ...credit, number: "CN-8", creditsInvoiceId: note, amount: 1, vatAmount: 0 }), /cannot reduce another credit note/);
      await refuses(invoices.update(w, id, { ...sent, amount: 1439, vatAmount: 0 }), /£14,400\.00 of payments are on it/);
      await refuses(invoices.match(w, note, { paymentIds: [full.id] }), /Credit note CN-7 takes money you paid/);
      const refund = await ledger.create(w, { type: "expense", category: "Refunds", payee: "Brightwater Hotels", amount: 1440, date: "2026-12-21" });
      await invoices.match(w, note, { paymentIds: [refund.id] });
      assert.equal(await vatOf(w, refund.id), 240);
      assert.equal(await owed(w), 2160);
      await refuses(invoices.remove(w, id), /Delete credit note CN-7 first/);
      await invoices.remove(w, note);
      await invoices.remove(w, id);
      assert.equal(await owed(w), 2160, "both payments then count on the days they moved");
    });
  });

  describe("when something changes afterwards", () => {
    it("refuses edits to a payment that its invoice cannot hold", async () => {
      const w = await books();
      const payment = await ledger.create(w, { ...received, amount: 5760, vatAmount: 960, date: "2026-11-12" });
      const id = await invoices.create(w, { ...sent, amount: 5000, vatAmount: 500, paymentIds: [payment.id] });
      const change = (input: ledger.UpdateInput) => ledger.update(w, payment.id, input, owner);
      await refuses(change({ amount: 4999.99, vatAmount: 960 }), /£5,000\.00 of this payment is on invoice 1042, so it cannot be lower than that/);
      await refuses(change({ type: "giving", vatAmount: null }), /has to stay income/);
      await refuses(change({ type: "expense" }), /has to stay income/);
      await refuses(change({ vatSettlement: true }), /cannot be a payment to or from HMRC/);
      await refuses(change({ vatAmount: 499 }), /has to be between £500\.00 and £1,260\.00/);
      await change({ vatAmount: 600 });
      assert.equal(await owed(w), 600);
      await change({ amount: 5000, vatAmount: 600 });
      assert.equal(await vatOf(w, payment.id), 500, "all of it is on the invoice now");
      for (const vatAmount of [0, 833.33, null]) {
        await refuses(change({ vatAmount }), /The VAT in this payment comes from invoice 1042/);
      }
      await change({ amount: 6000, date: "2026-11-01", payee: "Renamed", category: "Other sales" });
      assert.deepEqual([await vatOf(w, payment.id), await matched(w, id)], [500, [5000]]);
      assert.equal(await owed(w), 500);
    });

    it("counts VAT once when a payment is deleted or moves to another project or off one", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      const other = (await projects.list(w)).find(({ name }) => name === "CDN supply")!;
      for (const projectId of [other.id, null]) {
        await ledger.update(w, deposit.id, { projectId });
        assert.deepEqual([await owed(w), await matched(w, id)], [2038.4, [5760]]);
        assert.deepEqual((await invoices.list(w)).double_counts, []);
      }
      await ledger.remove(w, deposit.id);
      assert.deepEqual([await owed(w), await matched(w, id)], [2038.4, []]);
      assert.equal((await position(w)).awaiting_payment, 2400);
    });

    it("does not let a matched payment become a transfer until it is taken off", async () => {
      const w = await books();
      const [bank, savings] = await Promise.all(["Bank", "Savings"].map((name) => accounts.create(w, {
        name, accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-06-30",
      })));
      const payment = await ledger.create(w, { ...received, amount: 1200, date: "2026-12-01", accountId: bank.id });
      const id = await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200, paymentIds: [payment.id] });
      const held = /It is on invoice 1042\. Take it off the invoice first\./;
      assert.match((await getTransferOptions(w, payment.id)).blocked!, held);
      await refuses(changeToTransfer(w, payment.id, { otherAccountId: savings.id }), held);
      await invoices.unmatch(w, id, payment.id);
      assert.equal(await vatOf(w, payment.id), 200, "its VAT stays recorded");
      await ledger.update(w, payment.id, { vatAmount: null });
      await changeToTransfer(w, payment.id, { otherAccountId: savings.id });
      assert.equal(await ledger.getById(w, payment.id), null);
      assert.equal(await owed(w), 200);
    });

    it("stays matched when a bank import finds the payment, even with its date corrected", async () => {
      const w = await books({ startDate: "2026-10-01" });
      const bank = await accounts.create(w, {
        name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-06-30",
      });
      const first = await ledger.create(w, { ...received, amount: 33.33, date: "2026-11-02" });
      const second = await ledger.create(w, { ...received, amount: 66.67, date: "2026-11-03" });
      const id = await invoices.create(w, { ...sent, issueDate: "2027-01-05", amount: 100, vatAmount: 16.67, paymentIds: [first.id, second.id] });
      const rows = [{
        lineNumber: 2, amount: 33.33, date: "2026-11-03", type: "income" as const, category: "Sales", payee: "BRIGHTWATER",
        notes: null, tags: [], externalId: "bank-1",
      }];
      const review = await ledger.reviewImport(w, bank.id, rows);
      const option = review.questions?.[0].options[0];
      assert.ok(option, "the import asks about the payment");
      await ledger.importRows(w, bank.id, rows, "GBP", { 2: { match: option.id } });
      assert.equal((await ledger.getById(w, first.id))!.accountId, bank.id);
      assert.deepEqual((await matched(w, id)).sort(), [33.33, 66.67]);
      assert.equal(await owed(w), 16.67);
      assert.equal((await ledger.list(w)).length, 2);
      assert.deepEqual([await vatOf(w, first.id), await vatOf(w, second.id)], [5.56, 11.11]);
    });

    it("shows more still to pay when an outgoing's payment is undone", async () => {
      const w = await books();
      const occurrences = createRecurringMoneyOccurrences(fixedClock("2026-12-24T12:00:00Z"));
      const schedule = await recurring.create(w, { name: "Testing", amount: 420, type: "expense", dayOfMonth: 15 });
      const occurrenceId = recurringMoneyOccurrenceId(schedule.id, "2026-12-01");
      const settled = await occurrences.settle(w, { action: "mark-paid", occurrenceId });
      const id = await invoices.create(w, { ...bill, paymentIds: [settled.transactionId] });
      assert.equal(await owed(w), -70);
      await occurrences.settle(w, { action: "unmatch", occurrenceId, transactionId: settled.transactionId });
      assert.equal(await ledger.getById(w, settled.transactionId), null);
      assert.deepEqual([await matched(w, id), await owed(w)], [[], -70]);
    });

    it("follows an edited invoice, and refuses a total below what is on it", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      const id = await invoices.create(w, { ...sent, paymentIds: [deposit.id] });
      await refuses(invoices.update(w, id, { ...sent, amount: 5759.99, vatAmount: 0 }), /£5,760\.00 of payments are on it\. Take one off first/);
      await invoices.update(w, id, { ...sent, number: "1042A", vatAmount: 1200, issueDate: "2026-11-20" });
      assert.equal(await vatOf(w, deposit.id), 480);
      assert.equal(await owed(w), 838.4);
      const loose = await ledger.create(w, { ...received, amount: 100, date: "2026-12-22" });
      await invoices.match(w, id, { paymentIds: [loose.id] });
      await invoices.update(w, id, { ...sent, projectId: hdmi.id });
      assert.deepEqual(await countsFor(w, loose.id), [["HDMI TV stick", null, null, 100]]);
      assert.equal(await owed(w), 2038.4);
    });

    it("counts payments on the days they moved once their invoice is deleted", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      await invoices.remove(w, id);
      assert.equal(await owed(w), 598.4);
      assert.equal(await vatOf(w, deposit.id), 960);
      await refuses(invoices.remove(w, id), /not found/);
    });

    it("keeps invoices and their VAT when a project or a cost is deleted", async () => {
      const { w, hdmi, deposit, testing } = await example("invoices");
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      const received = await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      await projects.removeCost(w, hdmi.id, testing.id);
      assert.deepEqual([(await find(w, received)).project_id, (await find(w, received)).cost_id], [hdmi.id, null]);
      const payment = await ledger.create(w, { ...paid, amount: 420, date: TODAY });
      await refuses(invoices.match(w, received, { paymentIds: [payment.id] }), /Choose what invoice CTL-8831 is for on the project first/);
      await projects.remove(w, hdmi.id);
      assert.equal(await owed(w), 1968.4);
      assert.deepEqual([(await find(w, id)).project_id, await matched(w, id)], [null, [5760]]);
      await invoices.match(w, received, { paymentIds: [payment.id] });
      assert.equal(await owed(w), 1968.4);
    });

    it("lets go of a payment that no longer fits while invoices are hidden", async () => {
      const w = await books();
      const payment = await ledger.create(w, { ...received, amount: 1200, date: "2026-12-01" });
      const id = await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200, paymentIds: [payment.id] });
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "payments" });
      await ledger.update(w, payment.id, { vatAmount: 100 });
      assert.equal(await owed(w), 100);
      assert.equal((await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id))).length, 1);
      await ledger.update(w, payment.id, { amount: 600 });
      assert.equal((await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id))).length, 0);
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "invoices" });
      assert.equal(await owed(w), 300, "the invoice, and a payment on none");
    });

    it("gives payments their invoices' VAT again when invoices come back into use", async () => {
      const w = await books();
      await applyChristianStewardshipPreset(w, "2026-07-01");
      const range = { startDate: "2026-12-01", endDate: "2026-12-31" };
      const read = async () => [
        (await getAnalytics(w, "custom", range)).totalIncome,
        (await getReserveSummary(w)).find(({ bucket }) => bucket.key === "tithe")!.reservedMinor,
        (await getNetWorthSummary(w)).vat!.owed,
        await owed(w),
      ];
      const whole = await ledger.create(w, { ...received, amount: 1200, date: "2026-12-01" });
      const partly = await ledger.create(w, { ...received, amount: 3600, vatAmount: 600, date: "2026-12-02" });
      await invoices.create(w, { ...sent, amount: 1200, vatAmount: 200, paymentIds: [whole.id] });
      await invoices.create(w, { ...sent, number: "1043", amount: 1200, vatAmount: 200, paymentIds: [partly.id] });
      const before = await read();
      assert.deepEqual(before, [4000, 40000, 800, 800]);

      const again = [
        () => updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "invoices" }),
        () => chooseVatBasis(owner, w, "invoices"),
      ];
      for (const back of again) {
        await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "payments" });
        await ledger.update(w, whole.id, { vatAmount: 100 });
        assert.deepEqual(await read(), [4100, 41000, 700, 700]);
        await back();
        assert.deepEqual(await read(), before);
      }

      await chooseVatBasis(owner, w, "payments");
      await ledger.update(w, partly.id, { vatAmount: 500 });
      await chooseVatBasis(owner, w, "invoices");
      assert.equal(await vatOf(w, partly.id), 500, "the part on no invoice can still be corrected");
    });
  });

  describe("credit notes", () => {
    const refunded = { type: "expense" as const, category: "Refunds", payee: "Brightwater Hotels" };
    const note = { ...sent, number: "CN-7", issueDate: "2026-12-20", amount: 1440, vatAmount: 240 };
    const quarter = async (w: string) => quarters(w, "2027-04-20");
    /** An invoice paid in full in December, with VAT counting from October. */
    async function paidInvoice() {
      const w = await books({ startDate: "2026-10-01" });
      const id = await invoices.create(w, sent);
      await ledger.create(w, { ...received, amount: 14400, date: "2026-12-01", invoiceId: id });
      return { w, id, credit: { ...note, creditsInvoiceId: id } };
    }

    it("change nothing outside the VAT page, on a project or off one", async () => {
      const { w, hdmi, deposit, testing } = await example("invoices");
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      const billed = await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      const refund = await ledger.create(w, { ...refunded, amount: 1440, vatAmount: 240, date: "2026-12-22" });
      const before = await figures(w);
      assert.equal(await owed(w), 1968.4 - 240, "the refund alone");
      const credit = await invoices.create(w, { ...note, creditsInvoiceId: id });
      assert.equal(await owed(w), 1488.4, "taken off twice");
      const [warning] = (await invoices.list(w)).double_counts;
      assert.deepEqual([warning.invoice_id, warning.vat, warning.payments], [credit, 240, 1]);
      await invoices.match(w, credit, { paymentIds: [refund.id] });
      assert.equal(await owed(w), 1728.4);
      assert.deepEqual((await invoices.list(w)).double_counts, []);
      await invoices.create(w, { ...note, number: "S-1", creditsInvoiceId: billed, amount: 120, vatAmount: 20 });
      assert.equal(await owed(w), 1748.4);
      assert.deepEqual(await figures(w), before);
      const { awaiting_payment, projects: left } = await position(w);
      assert.equal(awaiting_payment, 1440, "the refund is owed again");
      assert.deepEqual(left, { to_receive: 1826, to_reclaim: 1304 }, "the plan still expects both");
    });

    it("take VAT off the day the refund moved, and follow the refund when it is corrected or deleted", async () => {
      const { w, credit } = await paidInvoice();
      const id = await invoices.create(w, credit);
      assert.deepEqual(await quarter(w), [2160, 0, 0]);
      const refund = await ledger.create(w, { ...refunded, amount: 1440, date: "2027-01-15" });
      assert.deepEqual((await position(w, "2027-04-20")).unchecked[0].invoice, { id, number: "CN-7", credits_invoice_id: credit.creditsInvoiceId });
      await invoices.match(w, id, { paymentIds: [refund.id] });
      assert.deepEqual(await quarter(w), [2400, -240, 0]);
      assert.equal(await vatOf(w, refund.id), 240);
      const { pieces } = await listCounted(w, { from: "2027-01-01", to: "2027-03-31" });
      assert.deepEqual(pieces.map(({ date, owed: vat, source, invoice_number }) => [date, vat, source, invoice_number]), [["2027-01-15", -240, "refund", "CN-7"]]);

      await ledger.update(w, refund.id, { date: "2027-04-02" });
      assert.deepEqual(await quarter(w), [2400, 0, -240]);
      const change = (input: ledger.UpdateInput) => ledger.update(w, refund.id, input, owner);
      await refuses(change({ amount: 1000 }), /£1,440\.00 of this payment is on credit note CN-7, so it cannot be lower than that\. Take it off the credit note first/);
      await refuses(change({ vatAmount: 0 }), /comes from credit note CN-7/);
      await refuses(change({ type: "income" }), /has to stay an expense/);
      assert.match((await getTransferOptions(w, refund.id)).blocked!, /It is on credit note CN-7\. Take it off the credit note first\./);
      await ledger.remove(w, refund.id);
      assert.deepEqual(await quarter(w), [2160, 0, 0], "no money moved after all");
    });

    it("split between a part refunded and a part off the bill", async () => {
      const { w, credit } = await paidInvoice();
      const id = await invoices.create(w, credit);
      const refund = await ledger.create(w, { ...refunded, amount: 1000, date: "2027-01-15" });
      await invoices.match(w, id, { paymentIds: [refund.id], amounts: { [refund.id]: 480 } });
      assert.deepEqual(await quarter(w), [2240, -80, 0]);
      assert.equal(await vatOf(w, refund.id), null, "nobody has checked the rest of it");
      await invoices.changeMatch(w, id, refund.id, { amount: 1000 });
      assert.deepEqual(await quarter(w), [2400 - 73.33, -166.67, 0]);
      assert.equal(await vatOf(w, refund.id), 166.67);
    });

    it("use the day typed for a refund only until one is matched", async () => {
      const { w, credit } = await paidInvoice();
      const id = await invoices.create(w, { ...credit, vatDate: "2027-01-15" });
      assert.deepEqual(await quarter(w), [2400, -240, 0]);
      const refund = await ledger.create(w, { ...refunded, amount: 720, date: "2027-01-15" });
      await invoices.match(w, id, { paymentIds: [refund.id] });
      assert.deepEqual(await quarter(w), [2280, -120, 0], "the half with no refund counts on the credit note's date");
      await invoices.unmatch(w, id, refund.id);
      await ledger.remove(w, refund.id);
      assert.deepEqual(await quarter(w), [2400, -240, 0], "the day typed is used again once no refund is matched");
      const again = await ledger.create(w, { ...refunded, amount: 720, date: "2027-01-15" });
      await invoices.match(w, id, { paymentIds: [again.id] });
      const together = { ...credit, number: "CN-8", vatDate: "2027-01-15", amount: 720, vatAmount: 120 };
      const other = await ledger.create(w, { ...refunded, amount: 360, date: "2027-01-15" });
      await invoices.create(w, { ...together, paymentIds: [other.id] });
      assert.deepEqual(await quarter(w), [2220, -180, 0]);
    });

    it("let a payment that now overpays its invoice go down a little at a time", async () => {
      const { w, id, credit } = await paidInvoice();
      await invoices.create(w, credit);
      const [{ transactionId }] = await db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id));
      await invoices.changeMatch(w, id, transactionId, { amount: 14000 });
      assert.deepEqual(await matched(w, id), [14000]);
      await refuses(invoices.changeMatch(w, id, transactionId, { amount: 14000.01 }), /Only £14,000\.00 of the payment/);
      await invoices.changeMatch(w, id, transactionId, { amount: 12000 });
      await refuses(invoices.changeMatch(w, id, transactionId, { amount: 12960.01 }), /Only £12,960\.00 of the payment/);
      await invoices.changeMatch(w, id, transactionId, { amount: 12960 });
      assert.deepEqual(await matched(w, id), [12960]);
    });

    it("stay matched when a bank import finds the refund, and when its date is then corrected", async () => {
      const { w, credit } = await paidInvoice();
      const bank = await accounts.create(w, {
        name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-06-30",
      });
      const refund = await ledger.create(w, { ...refunded, amount: 1440, date: "2026-12-31" });
      const id = await invoices.create(w, { ...credit, paymentIds: [refund.id] });
      assert.deepEqual(await quarter(w), [2160, 0, 0]);
      const rows = [{
        lineNumber: 2, amount: 1440, date: "2027-01-02", type: "expense" as const, category: "Refunds", payee: "BRIGHTWATER",
        notes: null, tags: [], externalId: "bank-1",
      }];
      const option = (await ledger.reviewImport(w, bank.id, rows)).questions?.[0].options[0];
      assert.ok(option, "the import asks about the refund");
      await ledger.importRows(w, bank.id, rows, "GBP", { 2: { match: option.id } });
      assert.deepEqual(await matched(w, id), [1440]);
      assert.deepEqual(await quarter(w), [2160, 0, 0], "an import keeps the day already recorded");
      await ledger.update(w, refund.id, { date: "2027-01-02" });
      assert.deepEqual(await quarter(w), [2400, -240, 0]);
      assert.equal(await vatOf(w, refund.id), 240);
    });

    it("leave what falls before the start date to the opening amount", async () => {
      const w = await books({ startDate: "2026-10-01", openingBalance: 2160 });
      const id = await invoices.create(w, { ...sent, issueDate: "2026-09-10" });
      const early = await ledger.create(w, { ...refunded, amount: 720, date: "2026-09-29" });
      const late = await ledger.create(w, { ...refunded, amount: 720, date: "2026-10-05" });
      await invoices.create(w, { ...note, creditsInvoiceId: id, issueDate: "2026-09-25", paymentIds: [early.id, late.id] });
      assert.deepEqual([await quarters(w), await owed(w)], [[-120], 2040]);
    });

    it("bring a supplier's VAT back, and put their refund on the invoice's project and cost", async () => {
      const { w, hdmi, testing } = await example("invoices");
      await applyChristianStewardshipPreset(w, "2026-07-01");
      const id = await invoices.create(w, { ...bill, projectId: hdmi.id, projectCostId: testing.id });
      const before = await owed(w);
      const back = await ledger.create(w, { type: "income", category: "Refunds", payee: "Crown Test Labs", amount: 120, date: "2026-12-23" });
      const look = async (input: object) => (await invoices.listPayments(w, {
        direction: "received", isCredit: true, projectId: hdmi.id, projectCostId: testing.id, party: "Crown Test Labs", search: "", ...input,
      })).map((row) => row.id);
      assert.deepEqual(await look({}), [back.id]);
      assert.deepEqual(await look({ isCredit: false }), []);
      await invoices.create(w, { ...note, creditsInvoiceId: id, amount: 120, vatAmount: 20, paymentIds: [back.id] });
      const row = (await ledger.getById(w, back.id))!;
      assert.deepEqual([await countsFor(w, back.id), row.vatAmount], [[["HDMI TV stick", "Safety testing", null, 120]], "20.00"]);
      assert.equal(await owed(w), before + 20);
      const loose = await invoices.create(w, { ...bill, number: "2" });
      const other = await ledger.create(w, { type: "income", category: "Refunds", payee: "Crown Test Labs", amount: 60, date: "2026-12-23" });
      await invoices.create(w, { ...note, number: "CN-8", creditsInvoiceId: loose, amount: 60, vatAmount: 10, paymentIds: [other.id] });
      await invoices.update(w, loose, { ...bill, number: "2", projectId: hdmi.id, projectCostId: testing.id });
      assert.deepEqual(await countsFor(w, other.id), [["HDMI TV stick", "Safety testing", null, 60]], "a refund follows its invoice onto a project");
    });

    it("offer a client's refund on its project, whichever cost it is under", async () => {
      const { w, hdmi, testing, deposit } = await example("invoices");
      const refund = await ledger.create(w, {
        ...refunded, amount: 1440, date: "2026-12-22", projectId: hdmi.id, projectCostId: testing.id,
      });
      const id = await invoices.create(w, { ...sent, projectId: hdmi.id, paymentIds: [deposit.id] });
      const found = await invoices.listPayments(w, {
        direction: "sent", isCredit: true, projectId: hdmi.id, projectCostId: null, party: "Brightwater Hotels", search: "",
      });
      assert.deepEqual(found.map((row) => row.id), [refund.id]);
      await invoices.create(w, { ...note, creditsInvoiceId: id, paymentIds: [refund.id] });
      assert.equal((await ledger.getById(w, refund.id))!.projectCostId, testing.id, "it stays under its cost");
    });

    it("never take off more than the invoice, in total, VAT or before VAT", async () => {
      const { w, id, credit } = await paidInvoice();
      await refuses(invoices.create(w, { ...credit, amount: 3000, vatAmount: 2400.01 }), /cannot take off more VAT than the invoice has. The most left is £2,400\.00/);
      await refuses(invoices.create(w, { ...credit, amount: 12000.01, vatAmount: 0 }), /at least £0\.01 of this has to be VAT/);
      const first = await invoices.create(w, { ...credit, amount: 7200, vatAmount: 1200 });
      await refuses(invoices.create(w, { ...credit, number: "CN-8", amount: 7200, vatAmount: 1200.01 }), /The most left is £1,200\.00/);
      const rest = { ...credit, number: "CN-8", amount: 7200, vatAmount: 1200 };
      const race = await Promise.allSettled(["CN-8", "CN-9", "CN-10"].map((number) => invoices.create(w, { ...rest, number })));
      assert.equal(race.filter(({ status }) => status === "fulfilled").length, 1);
      assert.equal(await owed(w), 0);
      await refuses(invoices.create(w, { ...credit, number: "CN-11", amount: 0.01, vatAmount: 0 }), /already cover this invoice in full/);
      await refuses(invoices.update(w, id, { ...sent, vatAmount: 2399 }), /Credit notes take £2,400\.00 of VAT off it/);
      await refuses(invoices.update(w, id, { ...sent, vatAmount: 2401 }), /Credit notes take £12,000\.00 before VAT off it/);
      await refuses(invoices.update(w, first, { ...credit, amount: 7200, vatAmount: 1201 }), /The most left is £1,200\.00/);
      await invoices.update(w, first, { ...credit, amount: 1200, vatAmount: 200, issueDate: "2027-01-03" });
      assert.deepEqual(await quarter(w), [1200, -200, 0]);
    });

    it("are hidden with invoices, and exported with what they reduce", async () => {
      const { w, id, credit } = await paidInvoice();
      const refund = await ledger.create(w, { ...refunded, amount: 1440, date: "2026-12-21" });
      await invoices.create(w, { ...credit, paymentIds: [refund.id] });
      await chooseVatBasis(owner, w, "payments");
      assert.equal(await owed(w), 2160);
      await chooseVatBasis(owner, w, "invoices");
      assert.equal(await owed(w), 2160);
      const { data } = await createWorkspaceExport(w);
      assert.deepEqual(data.invoices.map((row) => (row as { creditsInvoiceId: string | null }).creditsInvoiceId).sort(), [id, null].sort());
      assert.equal(data.invoicePayments.length, 2);
    });
  });

  describe("splitting a payment", () => {
    const january = { ...sent, issueDate: "2027-01-05", amount: 120, vatAmount: 20 };
    const read = (w: string) => quarters(w, "2027-01-20");

    it("puts the VAT of one deposit for two later invoices in the right quarters", async () => {
      const w = await books({ startDate: "2026-10-01" });
      const taxed = await invoices.create(w, january);
      const zero = await invoices.create(w, { ...january, number: "1043", vatAmount: 0 });
      const deposit = await ledger.create(w, { ...received, amount: 120, date: "2026-12-10" });
      const amounts = { [deposit.id]: 60 };
      await invoices.match(w, taxed, { paymentIds: [deposit.id], amounts });
      assert.deepEqual([await read(w), await vatOf(w, deposit.id)], [[10, 10], null]);
      await invoices.match(w, zero, { paymentIds: [deposit.id], amounts });
      assert.deepEqual([await read(w), await vatOf(w, deposit.id)], [[10, 10], 10]);
      assert.deepEqual((await invoices.listForPayment(w, deposit.id)).map(({ amount }) => amount), [60, 60]);
    });

    it("corrects a payment that filled the first invoice", async () => {
      const w = await books({ startDate: "2026-10-01" });
      const taxed = await invoices.create(w, january);
      const zero = await invoices.create(w, { ...january, number: "1043", vatAmount: 0 });
      const deposit = await ledger.create(w, { ...received, amount: 120, date: "2026-12-10", invoiceId: taxed });
      assert.deepEqual(await read(w), [20, 0]);
      await refuses(invoices.match(w, zero, { paymentIds: [deposit.id] }), /already on invoice 1042/);
      await invoices.changeMatch(w, taxed, deposit.id, { amount: 60 });
      assert.equal(await vatOf(w, deposit.id), 20, "its VAT stays recorded, as when it is taken off");
      await invoices.match(w, zero, { paymentIds: [deposit.id] });
      assert.deepEqual([await read(w), await vatOf(w, deposit.id)], [[10, 10], 10]);
      await refuses(invoices.changeMatch(w, taxed, deposit.id, { amount: 60.01 }), /Only £60\.00 of the payment of £120\.00 on 10 December 2026 fits on invoice 1042/);
      for (const amount of [0, -1, 1.001]) await refuses(invoices.changeMatch(w, taxed, deposit.id, { amount }), /above zero|2 decimal places/);
      assert.deepEqual([await matched(w, taxed), await matched(w, zero)], [[60], [60]]);
      await refuses(ledger.update(w, deposit.id, { amount: 119.99 }), /£120\.00 of this payment is on invoices 1042 and 1043/);
      await ledger.remove(w, deposit.id);
      assert.deepEqual(await read(w), [0, 20]);
    });

    it("saves a new payment on several invoices at once, or not at all", async () => {
      const { w, hdmi } = await example("invoices");
      await applyChristianStewardshipPreset(w, "2026-07-01");
      const one = await invoices.create(w, { ...sent, projectId: hdmi.id, amount: 1200, vatAmount: 200 });
      const two = await invoices.create(w, { ...sent, projectId: hdmi.id, number: "1043", amount: 1200, vatAmount: 0 });
      const payment = { ...received, amount: 1200, date: "2026-12-22", projectId: hdmi.id };
      const count = (await ledger.list(w)).length;
      const split = (first: number, second: number) => [{ invoiceId: one, amount: first }, { invoiceId: two, amount: second }];
      await refuses(ledger.create(w, { ...payment, invoiceMatches: split(600, 600.01) }), /Only £600\.00 of the payment .* fits on invoice 1043/);
      await refuses(ledger.create(w, { ...payment, invoiceMatches: split(600, 0) }), /above zero/);
      assert.deepEqual([(await ledger.list(w)).length, await matched(w, one)], [count, []]);
      const reserved = async () => (await getReserveSummary(w)).find(({ bucket }) => bucket.key === "tithe")!.reservedMinor;
      const before = await reserved();
      const saved = await ledger.create(w, { ...payment, invoiceMatches: split(600, 600) });
      assert.deepEqual([await matched(w, one), await matched(w, two), Number(saved.vatAmount)], [[600], [600], 100]);
      assert.equal(await reserved() - before, 11000, "a tenth of what is left without its VAT");
      const loose = await ledger.create(w, { ...payment, date: "2026-12-23" });
      await ledger.update(w, loose.id, { invoiceMatches: split(100, 500) });
      assert.deepEqual([await matched(w, one), await matched(w, two)], [[600, 100], [600, 500]]);
    });

    it("moves only the VAT page when an amount changes, and net worth when the invoices say something new", async () => {
      const { w, hdmi, deposit } = await example("invoices");
      const one = await invoices.create(w, { ...sent, projectId: hdmi.id, issueDate: "2027-01-05", paymentIds: [deposit.id] });
      const before = await figures(w);
      await invoices.changeMatch(w, one, deposit.id, { amount: 2880 });
      assert.deepEqual(await figures(w), before);
      const two = await invoices.create(w, {
        ...sent, projectId: hdmi.id, number: "1043", issueDate: "2027-01-06", amount: 2880, vatAmount: 0, paymentIds: [deposit.id],
      });
      assert.equal(await vatOf(w, deposit.id), 480);
      assert.deepEqual([before.netWorth.vat.owed, (await getNetWorthSummary(w)).vat!.owed], [598.4, 118.4]);
      await invoices.remove(w, two);
      await invoices.remove(w, one);
      assert.equal(await vatOf(w, deposit.id), 480);
    });

    it("never puts more on than there is when two people split at once", async () => {
      const w = await books();
      const ids = [await invoices.create(w, sent), await invoices.create(w, { ...sent, number: "1043" })];
      const payment = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-20" });
      const results = await Promise.allSettled(ids.map((id) =>
        invoices.match(w, id, { paymentIds: [payment.id], amounts: { [payment.id]: 600 } })));
      assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
      const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
      assert.match(refused.reason.message, /Only £400\.00 of the payment of £1,000\.00/);
    });

    it("lets editors change an amount, and not viewers or other workspaces", async () => {
      const w = await books();
      const payment = await ledger.create(w, { ...received, amount: 1000, date: "2026-12-20" });
      const id = await invoices.create(w, { ...sent, paymentIds: [payment.id] });
      const patch = (amount: number) => patchMatch(
        new NextRequest("http://localhost/api", { method: "PATCH", body: JSON.stringify({ amount }) }),
        { params: Promise.resolve({ id, transactionId: payment.id }) },
      );
      actor = viewer;
      assert.equal((await patch(500)).status, 401);
      actor = editor;
      assert.equal((await patch(500)).status, 200);
      assert.equal((await patch(1000.01)).status, 400);
      assert.deepEqual(await matched(w, id), [500]);
      const theirs = await books();
      await refuses(invoices.changeMatch(theirs, id, payment.id, { amount: 1 }), /not found or unauthorized/);
    });
  });

  describe("the settings and the export", () => {
    it("keeps VAT on while an invoice is in use, and forgets the choice when it goes off", async () => {
      const w = await books();
      const id = await invoices.create(w, { ...bill, vatAmount: 0 });
      assert.equal((await position(w)).can_turn_off, false);
      await refuses(updateVatSettings(owner, w, { startDate: null }), /an invoice is recorded/);
      await updateVatSettings(owner, w, { startDate: "2026-07-01", basis: "payments", quarterEnds: 2 });
      assert.equal((await position(w)).can_turn_off, true, "a hidden invoice does not hold it");
      const off = await updateVatSettings(owner, w, { startDate: null });
      assert.deepEqual([off.vatBasis, off.vatQuarterEnds], [null, null]);
      assert.equal(await getVatByQuarter(w, TODAY), null);
      assert.deepEqual(await invoices.list(w), { vat: null, invoices: [], double_counts: [] });
      assert.equal((await db.select().from(invoiceRows).where(eq(invoiceRows.id, id))).length, 1);
    });

    it("exports both tables and both settings", async () => {
      const w = await books();
      const payment = await ledger.create(w, { ...received, amount: 1200, date: "2026-12-01" });
      const id = await invoices.create(w, { ...sent, paymentIds: [payment.id] });
      const { version, workspace, data } = await createWorkspaceExport(w);
      assert.equal(version, 13);
      assert.deepEqual([workspace.vatBasis, workspace.vatQuarterEnds], ["invoices", null]);
      assert.deepEqual(data.invoices.map((row) => (row as { id: string }).id), [id]);
      assert.deepEqual(
        data.invoicePayments.map((row) => row as { transactionId: string; amount: string }).map((row) => [row.transactionId, row.amount]),
        [[payment.id, "1200.00"]],
      );
    });

    it("has the database refuse what the server should never send", async () => {
      const w = await books();
      const id = await invoices.create(w, sent);
      const put = (change: ReturnType<typeof sql>) => db.execute(sql`update invoices set ${change} where id = ${id}`);
      for (const change of [
        sql`amount = 0`, sql`vat_amount = -1`, sql`vat_amount = amount + 1`, sql`credits_invoice_id = id`,
      ]) await assert.rejects(put(change));
      await assert.rejects(db.execute(sql`update workspaces set vat_quarter_ends = 3 where id = ${w}`));
      await db.delete(invoiceRows).where(and(eq(invoiceRows.id, id), eq(invoiceRows.workspaceId, w)));
    });
  });
});
