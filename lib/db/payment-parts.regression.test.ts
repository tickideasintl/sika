import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as getClient } from "@/app/api/clients/[id]/route";
import { GET as getChecks, POST as postCheck } from "@/app/api/invoices/checks/route";
import { GET as getTransactions } from "@/app/api/transactions/route";
import { GET as getPaymentInvoices } from "@/app/api/transactions/[id]/invoices/route";
import { db } from "@/db/client";
import { invoicePayments, transactions, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { projectProfit } from "@/lib/project-profit";
import { settle } from "@/lib/recurring-money-occurrences";
import type { ApiPartCheck } from "@/types";
import { getAnalytics } from "./analytics";
import * as budgets from "./budgets";
import * as clients from "./clients";
import * as accounts from "./financial-accounts";
import * as invoices from "./invoices";
import { getNetWorthSummary } from "./net-worth";
import { listParts } from "./payment-parts";
import * as projects from "./projects";
import * as recurring from "./recurring-outgoings";
import { applyChristianStewardshipPreset, getReserveSummary } from "./stewardship-allocations";
import * as ledger from "./transactions";
import { updateVatSettings } from "./vat";
import { getVatByQuarter } from "./vat-by-quarter";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const party = "Juno Cafe";
const sent = { direction: "sent", party, issueDate: "2026-11-10" };
const supplier = "Crown Test Labs";

describe("one payment for more than one thing", { skip: !process.env.DATABASE_URL }, () => {
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let current: string;

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, viewer].map((id) => ({ id, name: "Person", email: `parts-${id}@example.com` })));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": current }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });
  after(async () => {
    mock.restoreAll();
    for (const id of [owner, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  const receive = (w: string, amount: number, rest: object = {}) =>
    ledger.create(w, { type: "income", category: "Sales", payee: party, amount, date: "2026-12-01", ...rest } as never);
  const spend = (w: string, amount: number, rest: object = {}) =>
    ledger.create(w, { type: "expense", category: "Travel", payee: supplier, amount, date: "2026-11-02", ...rest } as never);

  async function books() {
    const { id: w } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    await db.insert(workspaceMemberships).values({ workspaceId: w, userId: viewer, role: "viewer" });
    await updateVatSettings(owner, w, { startDate: "2026-10-01", openingBalance: 0, basis: "invoices" });
    current = w;
    actor = owner;
    const bank = await accounts.create(w, {
      name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 5000, openingDate: "2026-09-30",
    });
    return { w, bank };
  }

  /** The example in the change: £1,700.00 for a project, and £200.00 for costs billed to the same client. */
  async function example() {
    const { w, bank } = await books();
    const juno = (await clients.create(w, { name: party })).id;
    const menus = await projects.create(w, { name: "Cafe menus", clientId: juno });
    await spend(w, 200, { clientId: juno, vatAmount: 0, rebillVatMode: "none", accountId: bank.id });
    const forMenus = await invoices.create(w, { ...sent, number: "1042", amount: 1700, vatAmount: 283.33, projectId: menus });
    const forCosts = await invoices.create(w, { ...sent, number: "1043", amount: 200, vatAmount: 33.33, clientId: juno });
    return { w, bank, juno, menus, forMenus, forCosts };
  }

  const onProject = async (w: string, id: string) =>
    (await projects.get(w, id)).payments.map(({ amount, vat_amount: vat }) => [amount, vat]);

  /** What a client has paid, once their page, the statement and the list of activity agree. */
  async function receivedFrom(w: string, id: string) {
    const { received } = await clients.getWithRollup(w, id);
    const statement = await clients.getStatementData(w, id);
    assert.equal(statement.totalReceived, received);
    const activity = (await (await getClient(new NextRequest("http://sika.test"), { params: Promise.resolve({ id }) })).json())
      .activity as { type: string; amount: number }[];
    assert.equal(activity.filter(({ type }) => type === "income").reduce((sum, { amount }) => sum + amount, 0), received);
    return received;
  }
  const money = async (w: string, { menus, juno }: { menus: string; juno: string }) => ({
    project: (await onProject(w, menus)).reduce((sum, [amount]) => sum + amount!, 0),
    client: await receivedFrom(w, juno),
  });

  /** Every figure that must not care what a payment is for. */
  const ledgerFigures = async (w: string, bank: string) => JSON.parse(JSON.stringify({
    reports: await getAnalytics(w, "custom", { startDate: "2026-10-01", endDate: "2026-12-31" }),
    giving: await getReserveSummary(w),
    budgets: await budgets.getWithSpending(w),
    netWorth: await getNetWorthSummary(w),
    balance: (await accounts.getById(w, bank)).currentBalance,
    count: (await ledger.list(w)).length,
  }));

  it("counts £1,700.00 on the project and £200.00 for the client, in either order and wherever it was recorded", async () => {
    for (const costsFirst of [false, true]) {
      for (const recorded of ["nowhere", "client", "project"]) {
        const at = await example();
        const { w, juno, menus, forMenus, forCosts } = at;
        const paid = await receive(w, 1900, {
          ...(recorded === "client" && { clientId: juno }), ...(recorded === "project" && { projectId: menus }),
        });
        for (const id of costsFirst ? [forCosts, forMenus] : [forMenus, forCosts]) {
          await invoices.match(w, id, { paymentIds: [paid.id], amounts: {} });
        }
        assert.deepEqual(await money(w, at), { project: 1700, client: 200 }, `${recorded}, costs first: ${costsFirst}`);
        assert.deepEqual(await onProject(w, menus), [[1700, 283.33]]);
        const statement = await clients.getStatementData(w, juno);
        assert.deepEqual(
          statement.rows.filter(({ payment }) => payment).map(({ payment, note }) => [payment, note]), [[200, "£200.00 of £1,900.00"]],
        );
        assert.equal(statement.closingBalance, 0);
        assert.deepEqual(
          (await listParts(w, paid.id)).map((part) => [part.project_name ?? part.client_name, part.amount, part.own_amount, part.invoices[0].number]),
          [["Cafe menus", 1700, 0, "1042"], [party, 200, 0, "1043"]],
        );
      }
    }
  });

  it("leaves the part for billed costs out of the VAT a project still has to invoice", async () => {
    for (const costsFirst of [false, true]) {
      const { w, juno, menus, forMenus, forCosts } = await example();
      await projects.addProduct(w, menus, { name: "Menu", quantity: 100, unitPrice: 30, vatMode: "plus", vatRateBasisPoints: 2000 });
      const toInvoice = async () => (await getVatByQuarter(w, "2026-12-24"))!.projects!.to_receive;
      assert.equal(await toInvoice(), 316.67, "£600.00 of VAT in the plan, less the £283.33 invoiced");
      const paid = await receive(w, 2020, { projectId: menus, vatAmount: 336.66 });
      assert.equal(await toInvoice(), 0, "until it is matched, all of its VAT is the project's");
      for (const id of costsFirst ? [forCosts, forMenus] : [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
      assert.deepEqual(await money(w, { menus, juno }), { project: 1820, client: 200 });
      assert.equal(await toInvoice(), 296.67, "less the £20.00 in what is on no invoice, and not the client's £33.33");
    }
  });

  it("is one payment everywhere else, and moves no other figure", async () => {
    const at = await example();
    const { w, bank, juno, forMenus, forCosts } = at;
    await applyChristianStewardshipPreset(w, "2026-10-01");
    const paid = await receive(w, 1900, { accountId: bank.id, vatAmount: 316.66 });
    const before = await ledgerFigures(w, bank.id);
    await invoices.match(w, forCosts, { paymentIds: [paid.id] });
    await invoices.match(w, forMenus, { paymentIds: [paid.id] });
    assert.deepEqual(await ledgerFigures(w, bank.id), before);
    assert.equal((await getVatByQuarter(w, "2026-12-24"))!.owed, 316.66, "its VAT counts once, from the invoices");

    const listed = async (query: string) => (await (await getTransactions(new NextRequest(`http://sika.test/?${query}`))).json())
      .transactions.map((row: { type: string; amount: number }) => [row.type, row.amount]);
    assert.deepEqual(await listed("type=income"), [["income", 1900]]);
    assert.deepEqual(await listed(`type=income&clientId=${juno}`), [["income", 1900]], "found by client, and shown as the one payment it is");

    const { currentBalance } = await accounts.getById(w, bank.id);
    assert.equal((await accounts.reconcile(w, bank.id, { statementDate: "2026-12-23", statementBalance: currentBalance })).reconciled, true);
    await invoices.unmatch(w, forCosts, paid.id);
    await invoices.match(w, forCosts, { paymentIds: [paid.id] });
    assert.deepEqual(await money(w, at), { project: 1700, client: 200 }, "a reconciled payment can still be divided");
  });

  it("stays right through every later change", async () => {
    const at = await example();
    const { w, juno, menus, forMenus, forCosts } = at;
    const paid = await receive(w, 1900);
    const match = async () => {
      await invoices.match(w, forMenus, { paymentIds: [paid.id] });
      await invoices.match(w, forCosts, { paymentIds: [paid.id] });
    };
    await match();

    await invoices.changeMatch(w, forCosts, paid.id, { amount: 150 });
    assert.deepEqual(await money(w, at), { project: 1700, client: 150 });
    await ledger.update(w, paid.id, { clientId: juno });
    assert.deepEqual(await money(w, at), { project: 1700, client: 200 }, "the rest is where the payment is");
    await assert.rejects(invoices.changeMatch(w, forCosts, paid.id, { amount: 200.01 }), /Only £200\.00/);
    await invoices.changeMatch(w, forCosts, paid.id, { amount: 200 });
    await ledger.update(w, paid.id, { clientId: null });

    await invoices.unmatch(w, forCosts, paid.id);
    assert.deepEqual(await money(w, at), { project: 1700, client: 0 });
    await invoices.unmatch(w, forMenus, paid.id);
    assert.deepEqual(await money(w, at), { project: 0, client: 0 });
    await match();

    await ledger.update(w, paid.id, { amount: 2000, date: "2026-12-02" });
    assert.deepEqual(await money(w, at), { project: 1700, client: 200 });
    await assert.rejects(ledger.update(w, paid.id, { amount: 1899.99 }), /cannot be lower than that/);

    const signs = await projects.create(w, { name: "Shop signs", clientId: juno });
    const other = (await clients.create(w, { name: "Elm Studio" })).id;
    const menusInvoice = { ...sent, number: "1042", amount: 1700, vatAmount: 283.33 };
    const costsInvoice = { ...sent, number: "1043", amount: 200, vatAmount: 33.33 };
    await invoices.update(w, forMenus, { ...menusInvoice, projectId: signs });
    assert.deepEqual([await money(w, at), await onProject(w, signs)], [{ project: 0, client: 200 }, [[1700, 283.33]]]);
    await invoices.update(w, forCosts, { ...costsInvoice, clientId: other });
    assert.deepEqual([await receivedFrom(w, juno), await receivedFrom(w, other)], [0, 200]);
    await invoices.update(w, forCosts, costsInvoice);
    assert.equal(await receivedFrom(w, other), 0, "an invoice for nobody leaves its part with the payment");
    await invoices.update(w, forMenus, { ...menusInvoice, clientId: juno });
    await invoices.update(w, forCosts, { ...costsInvoice, projectId: menus });
    assert.deepEqual(await money(w, at), { project: 200, client: 1700 });

    await invoices.remove(w, forCosts);
    assert.deepEqual(await money(w, at), { project: 0, client: 1700 });
    await ledger.remove(w, paid.id);
    assert.deepEqual(await money(w, at), { project: 0, client: 0 });
  });

  it("puts a deleted project's or client's part nowhere, and leaves the other", async () => {
    const at = await example();
    const { w, juno, menus, forMenus, forCosts } = at;
    const paid = await receive(w, 1900, { clientId: juno });
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    await projects.remove(w, menus);
    assert.equal(await receivedFrom(w, juno), 200, "the project's money was never for the costs billed to them");
    await clients.remove(w, juno);
    assert.deepEqual((await listParts(w, paid.id)).map((part) => [part.project_id, part.client_id, part.amount]), [[null, null, 1900]]);
    assert.equal((await ledger.list(w, { type: "income" })).length, 1);
  });

  it("stays divided when a bank import turns out to be the same payment", async () => {
    const at = await example();
    const { w, bank, forMenus, forCosts } = at;
    const paid = await receive(w, 1900);
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    const rows = [{
      lineNumber: 2, amount: 1900, date: "2026-12-03", type: "income" as const, category: "Sales", payee: "JUNO CAFE LTD",
      notes: null, tags: [], externalId: "bank-1",
    }];
    const { questions = [] } = await ledger.reviewImport(w, bank.id, rows);
    await ledger.importRows(w, bank.id, rows, "GBP", { 2: { match: questions[0].options[0].id } });
    const income = await ledger.list(w, { type: "income" });
    assert.deepEqual(income.map(({ id, accountId }) => [id, accountId]), [[paid.id, bank.id]]);
    assert.deepEqual(await money(w, at), { project: 1700, client: 200 });
  });

  it("never lets the parts come to more than the payment", async () => {
    const { w, juno, forMenus, forCosts } = await example();
    const paid = await receive(w, 1900);
    const extra = await invoices.create(w, { ...sent, number: "1044", amount: 500, vatAmount: 0, clientId: juno });
    await Promise.allSettled([forMenus, forCosts, extra].map((id) => invoices.match(w, id, { paymentIds: [paid.id] })));
    const parts = await listParts(w, paid.id);
    assert.equal(parts.reduce((sum, { amount }) => sum + Math.round(amount * 100), 0), 190000);
    const matched = await db.select().from(invoicePayments).where(eq(invoicePayments.transactionId, paid.id));
    assert.ok(matched.reduce((sum, { amount }) => sum + Number(amount), 0) <= 1900);
  });

  it("divides a dollar payment, with its fee on the largest part and what was entered untouched", async () => {
    const at = await example();
    const { w, juno, menus, forMenus, forCosts } = at;
    const foreign = { originalCurrency: "USD", originalAmount: 2406.67, feeAmount: 10 };
    const paid = await receive(w, 1910, { ...foreign, vatAmount: 0, clientId: juno });
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    assert.deepEqual(await money(w, at), { project: 1710, client: 200 });
    const [part] = (await projects.get(w, menus)).payments;
    assert.deepEqual([part.fee_amount, part.original_amount, part.whole_amount], [10, 2153.34, 1910]);
    const saved = (await ledger.getById(w, paid.id))!;
    assert.deepEqual([Number(saved.amount), Number(saved.originalAmount), Number(saved.feeAmount)], [1910, 2406.67, 10]);
  });

  it("divides a refund that covers a project's credit note and a client's", async () => {
    const at = await example();
    const { w, juno, menus, forMenus, forCosts } = at;
    const paid = await receive(w, 1900);
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    const credit = { direction: "sent", issueDate: "2026-12-10", party };
    const onMenus = await invoices.create(w, { ...credit, number: "CN-1", creditsInvoiceId: forMenus, amount: 170, vatAmount: 28.33 });
    const onCosts = await invoices.create(w, {
      ...credit, number: "CN-2", creditsInvoiceId: forCosts, amount: 20, vatAmount: 3.33, billedCostsAmount: 20,
    });
    const refunds = await projects.addCost(w, menus, { group: "other", name: "Refunds", plannedAmount: 0, vatMode: "none", shareBasisPoints: 0 });
    const back = await spend(w, 190, { payee: party, date: "2026-12-12", projectId: menus, projectCostId: refunds });
    for (const id of [onMenus, onCosts]) await invoices.match(w, id, { paymentIds: [back.id] });

    const { fronted, credited, refunded, received, notYetRecovered, owedBack } = await clients.getWithRollup(w, juno);
    assert.deepEqual([fronted, credited, refunded, received, notYetRecovered, owedBack], [220, 20, 20, 200, 0, 0]);
    const cost = (await projects.get(w, menus)).payments.find(({ type }) => type === "expense")!;
    assert.deepEqual([cost.cost_id, cost.amount, cost.vat_amount], [refunds, 170, 28.33]);
    const lines = (await clients.getStatementData(w, juno)).rows.filter(({ kind }) => kind === "refund");
    assert.deepEqual(lines.map(({ fronted: out, refund }) => [out, refund]), [[20, 20]]);
  });

  it("covers two projects for a client, two for a supplier, and two clients", async () => {
    const { w, juno, menus, forMenus, forCosts } = await example();
    const signs = await projects.create(w, { name: "Shop signs", clientId: juno });
    const forSigns = await invoices.create(w, { ...sent, number: "1044", amount: 300, vatAmount: 50, projectId: signs });
    const paid = await receive(w, 2000, { projectId: menus });
    for (const id of [forSigns, forMenus]) await invoices.match(w, id, { paymentIds: [paid.id] });
    assert.deepEqual([await onProject(w, menus), await onProject(w, signs)], [[[1700, 283.33]], [[300, 50]]]);

    const other = (await clients.create(w, { name: "Elm Studio" })).id;
    const forOther = await invoices.create(w, { ...sent, number: "1045", amount: 50, vatAmount: 0, clientId: other });
    const both = await receive(w, 250);
    for (const id of [forCosts, forOther]) await invoices.match(w, id, { paymentIds: [both.id] });
    assert.deepEqual([await receivedFrom(w, juno), await receivedFrom(w, other)], [200, 50]);

    const costOn = (project: string) => projects.addCost(w, project, {
      group: "production", name: "Printing", plannedAmount: 100, vatMode: "none", shareBasisPoints: 0,
    });
    const [printMenus, printSigns] = [await costOn(menus), await costOn(signs)];
    const bill = { direction: "received", party: supplier, issueDate: "2026-11-20" };
    const one = await invoices.create(w, { ...bill, number: "A", amount: 120, vatAmount: 20, projectId: menus, projectCostId: printMenus });
    const two = await invoices.create(w, { ...bill, number: "B", amount: 60, vatAmount: 10, projectId: signs, projectCostId: printSigns });
    const cost = await spend(w, 180);
    for (const id of [one, two]) await invoices.match(w, id, { paymentIds: [cost.id] });
    const spent = async (id: string) => {
      const project = (await projects.get(w, id));
      return project.payments.filter(({ type }) => type === "expense").map((row) => [row.cost_id, row.amount, row.vat_amount]);
    };
    assert.deepEqual([await spent(menus), await spent(signs)], [[[printMenus, 120, 20]], [[printSigns, 60, 10]]]);
    assert.equal(projectProfit((await projects.get(w, signs))).receivedLessSpent, 20000);
    await assert.rejects(projects.removeCost(w, signs, printSigns), /Payments are recorded on this cost/);
  });

  it("shows a client the full amount of a payment only when all of it is theirs", async () => {
    const { w, juno, menus, forMenus, forCosts } = await example();
    const other = (await clients.create(w, { name: "Elm Studio" })).id;
    const signs = await projects.create(w, { name: "Shop signs", clientId: other });
    const shown = async (id: string, transactionId: string) => {
      const row = (await clients.getStatementData(w, id)).rows.find((line) => line.id === `tx:${transactionId}`)!;
      const { activity } = await (await getClient(new NextRequest("http://sika.test"), { params: Promise.resolve({ id }) })).json();
      const { amount, whole_amount: whole } = activity.find((line: { id: string }) => line.id === transactionId);
      return [row.payment + row.fronted, row.description, row.note, amount, whole];
    };
    const notes = "£1,900.00 for Juno and Elm";
    const plain = "Payment received (Sales)";

    const onlyJuno = await receive(w, 1900, { notes: "Menus and train" });
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [onlyJuno.id] });
    assert.deepEqual(await shown(juno, onlyJuno.id), [200, "Menus and train", "£200.00 of £1,900.00, Sales", 200, 1900]);
    await projects.update(w, menus, { clientId: other });
    assert.deepEqual(await shown(juno, onlyJuno.id), [200, plain, null, 200, 200], "the project is another client's now");
    await ledger.remove(w, onlyJuno.id);

    const forElm = await invoices.create(w, { ...sent, number: "1045", amount: 1700, vatAmount: 0, clientId: other });
    const both = await receive(w, 1900, { notes });
    await invoices.match(w, forCosts, { paymentIds: [both.id] });
    assert.deepEqual(await shown(juno, both.id), [200, plain, null, 200, 200], "nobody has said whose the rest is");
    await invoices.match(w, forElm, { paymentIds: [both.id] });
    assert.deepEqual(await shown(juno, both.id), [200, plain, null, 200, 200]);
    assert.deepEqual(await shown(other, both.id), [1700, plain, null, 1700, 1700]);
    await ledger.remove(w, both.id);

    const forSigns = await invoices.create(w, { ...sent, number: "1046", amount: 1700, vatAmount: 0, projectId: signs });
    const withProject = await receive(w, 1900, { notes });
    for (const id of [forCosts, forSigns]) await invoices.match(w, id, { paymentIds: [withProject.id] });
    assert.deepEqual(await shown(juno, withProject.id), [200, plain, null, 200, 200]);
    assert.ok(!JSON.stringify(await clients.getStatementData(w, juno)).includes("1,900"));
  });

  it("moves only the part on no invoice, and offers only that", async () => {
    const { w, menus, forCosts } = await example();
    const signs = await projects.create(w, { name: "Shop signs" });
    const paid = await receive(w, 1900);
    await invoices.match(w, forCosts, { paymentIds: [paid.id] });
    const [offered] = await projects.listAttachable(w, { type: "income", search: "" });
    assert.deepEqual([offered.amount, offered.whole_amount], [1700, 1900]);
    for (const project of [menus, signs]) {
      await ledger.update(w, paid.id, { projectId: project });
      assert.deepEqual((await onProject(w, project)).map(([amount]) => amount), [1700]);
    }
    await ledger.update(w, paid.id, { projectId: null });
    await invoices.match(w, await invoices.create(w, { ...sent, number: "1046", amount: 1700, vatAmount: 0, projectId: menus }), { paymentIds: [paid.id] });
    assert.deepEqual(await projects.listAttachable(w, { type: "income", search: "" }), []);
  });

  it("does not count a payment twice that already settles an outgoing billed to a client", async () => {
    const { w, juno, menus } = await example();
    const cost = await projects.addCost(w, menus, { group: "other", name: "Hosting", plannedAmount: 30, vatMode: "none", shareBasisPoints: 0 });
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const make = (name: string) => recurring.create(w, { name, amount: 30, dayOfMonth: 5, category: "Hosting", clientId: juno, rebillMode: "at_cost" });
    const occurrence = (id: string) => `recurring-money:${id}:${month}`;
    const { transactionId } = await settle(w, { action: "mark-paid", occurrenceId: occurrence((await make("Hosting")).id) });
    const bill = await invoices.create(w, {
      direction: "received", party: supplier, number: "H1", issueDate: "2026-11-20", amount: 60, vatAmount: 0, projectId: menus, projectCostId: cost,
    });
    await assert.rejects(invoices.match(w, bill, { paymentIds: [transactionId] }), /settles an outgoing billed to a client/);
    const loose = await spend(w, 30);
    await invoices.match(w, bill, { paymentIds: [loose.id] });
    const second = await make("Domains");
    await assert.rejects(
      settle(w, { action: "match", occurrenceId: occurrence(second.id), transactionId: loose.id }), /would count twice/,
    );
  });

  it("keeps the money where most of it was when a change takes it off hidden invoices", async () => {
    const at = await example();
    const { w, forMenus, forCosts } = at;
    const paid = await receive(w, 1900);
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    await updateVatSettings(owner, w, { startDate: "2026-10-01", basis: "payments" });
    assert.deepEqual(await money(w, at), { project: 1700, client: 200 }, "however VAT is counted");
    await ledger.update(w, paid.id, { amount: 1800 });
    assert.deepEqual(await money(w, at), { project: 1800, client: 0 });
  });

  describe("payments matched before this", () => {
    /** The example as 1.3.0 left it: all of it on the project, and nothing for the client. */
    async function old() {
      const at = await example();
      const paid = await receive(at.w, 1900, { projectId: at.menus });
      for (const id of [at.forMenus, at.forCosts]) await invoices.match(at.w, id, { paymentIds: [paid.id] });
      await db.update(invoicePayments).set({ hasPlace: false, clientId: null, needsCheck: true })
        .where(and(eq(invoicePayments.transactionId, paid.id), eq(invoicePayments.invoiceId, at.forCosts)));
      return { ...at, paid };
    }
    const checks = async () => (await (await getChecks()).json()).checks as ApiPartCheck[];
    const answer = (body: object) => postCheck(new NextRequest("http://sika.test", { method: "POST", body: JSON.stringify(body) }));

    it("change nothing until someone says, and then count the part or leave it", async () => {
      for (const move of [true, false]) {
        const at = await old();
        assert.deepEqual(await money(at.w, at), { project: 1900, client: 0 });
        const [check, ...others] = await checks();
        assert.deepEqual(others, []);
        assert.deepEqual(
          [check.invoice_number, check.amount, check.payment_amount, check.counts_on.project_name, check.belongs_on.client_name],
          ["1043", 200, 1900, "Cafe menus", party],
        );
        const body = { invoiceId: at.forCosts, transactionId: at.paid.id, move };
        assert.equal((await answer(body)).status, 200);
        assert.deepEqual(await money(at.w, at), move ? { project: 1700, client: 200 } : { project: 1900, client: 0 });
        assert.deepEqual(await checks(), []);
        assert.match((await (await answer(body)).json()).error, /already answered/);
      }
    });

    it("are not asked about once something else has settled it", async () => {
      const moved = await old();
      await ledger.update(moved.w, moved.paid.id, { projectId: null, clientId: moved.juno });
      assert.deepEqual([await checks(), await money(moved.w, moved)], [[], { project: 1700, client: 200 }]);

      const unlinked = await old();
      await clients.remove(unlinked.w, unlinked.juno);
      assert.deepEqual(await checks(), []);

      const { w, juno, menus, forMenus } = await example();
      const signs = await projects.create(w, { name: "Shop signs", clientId: juno });
      const paid = await receive(w, 1700, { projectId: signs });
      await invoices.match(w, forMenus, { paymentIds: [paid.id] });
      await db.update(invoicePayments).set({ hasPlace: false, projectId: null, needsCheck: true }).where(eq(invoicePayments.transactionId, paid.id));
      assert.equal((await checks())[0].belongs_on.project_name, "Cafe menus");
      await projects.remove(w, menus);
      assert.deepEqual(await checks(), [], "the project's money was never for costs billed to its client");
      assert.deepEqual([(await onProject(w, signs)).map(([amount]) => amount), await receivedFrom(w, juno)], [[1700], 0]);
    });

    it("are shown to viewers, who cannot answer, and never to another workspace", async () => {
      const at = await old();
      const body = { invoiceId: at.forCosts, transactionId: at.paid.id, move: true };
      const other = await books();
      assert.deepEqual(await checks(), []);
      assert.notEqual((await answer(body)).status, 200);
      const parts = await (await getPaymentInvoices(new NextRequest("http://sika.test"), { params: Promise.resolve({ id: at.paid.id }) })).json();
      assert.deepEqual(parts, { invoices: [], parts: [] });
      assert.deepEqual(await listParts(other.w, at.paid.id), []);
      current = at.w;
      actor = viewer;
      assert.equal((await checks()).length, 1);
      assert.equal((await answer(body)).status, 401);
      assert.deepEqual(await money(at.w, at), { project: 1900, client: 0 });
      actor = owner;
    });
  });

  it("exports where each part counts, and refuses a place the database cannot mean", async () => {
    const { w, juno, menus, forMenus, forCosts } = await example();
    const paid = await receive(w, 1900);
    for (const id of [forMenus, forCosts]) await invoices.match(w, id, { paymentIds: [paid.id] });
    const { data } = await createWorkspaceExport(w) as unknown as { data: { invoicePayments: Record<string, unknown>[] } };
    const place = (invoiceId: string) => {
      const row = data.invoicePayments.find((match) => match.invoiceId === invoiceId)!;
      return [row.hasPlace, row.projectId, row.clientId, row.needsCheck];
    };
    assert.deepEqual([place(forMenus), place(forCosts)], [[true, menus, null, false], [true, null, juno, false]]);
    const change = (values: Partial<typeof invoicePayments.$inferInsert>) =>
      db.update(invoicePayments).set(values).where(eq(invoicePayments.invoiceId, forMenus));
    await assert.rejects(change({ clientId: juno }));
    await assert.rejects(change({ hasPlace: false }));
    await assert.rejects(change({ needsCheck: true }));
    assert.equal((await db.select().from(transactions).where(eq(transactions.id, paid.id)))[0].projectId, null, "the payment itself does not move");
  });
});
