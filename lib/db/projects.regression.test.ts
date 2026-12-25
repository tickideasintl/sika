import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as readClient } from "@/app/api/clients/[id]/route";
import { GET as listAttachable } from "@/app/api/projects/attachable-payments/route";
import { GET as findSame } from "@/app/api/projects/same-payment/route";
import { DELETE as deleteCost, PATCH as patchCost } from "@/app/api/projects/[id]/costs/[costId]/route";
import { POST as postCost } from "@/app/api/projects/[id]/costs/route";
import { DELETE as deleteProduct, PATCH as patchProduct } from "@/app/api/projects/[id]/products/[productId]/route";
import { POST as postProduct } from "@/app/api/projects/[id]/products/route";
import { DELETE as deleteProject, GET as readProject, PATCH as patchProject } from "@/app/api/projects/[id]/route";
import { GET as listProjects, POST as postProject } from "@/app/api/projects/route";
import { DELETE as deletePayment, PATCH as patchPayment } from "@/app/api/transactions/[id]/route";
import { GET as listPayments, POST as postPayment } from "@/app/api/transactions/route";
import { GET as readVat } from "@/app/api/vat/route";
import { db } from "@/db/client";
import { projectCosts, projects, transactions, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { exampleProjects } from "@/lib/project-examples.fixture";
import { projectProfit } from "@/lib/project-profit";
import { settle } from "@/lib/recurring-money-occurrences";
import type { ApiAttachablePayment, ApiProject, ApiProjectSummary, ApiTransaction } from "@/types";
import { getAnalytics } from "./analytics";
import * as clients from "./clients";
import * as financialAccounts from "./financial-accounts";
import * as projectsService from "./projects";
import * as recurring from "./recurring-outgoings";
import { lockWorkspaceLedger } from "./ledger-lock";
import { saveExampleProject } from "./project-examples.fixture";
import * as ledger from "./transactions";
import { findPossibleHmrcPayment, updateVatSettings } from "./vat";
import { correctCurrencyLabel, getCurrencyStatus } from "./workspace-currency";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const autumn = { startDate: "2026-07-01", endDate: "2026-12-31" };
const noVat = { vatMode: "none" };
const plusVat = { vatMode: "plus", vatRateBasisPoints: 2000 };

describe("projects", { skip: !process.env.DATABASE_URL }, () => {
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let workspaceId: string;

  async function books({ vat = true, currency = "GBP" } = {}) {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency });
    await db.insert(workspaceMemberships).values({ workspaceId: id, userId: viewer, role: "viewer" });
    if (vat) await updateVatSettings(owner, id, { startDate: "2026-10-01" });
    workspaceId = id;
    return id;
  }

  const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
  const request = (method: string, body?: object, query = "") => new NextRequest(`http://localhost/api${query}`, {
    method, ...(body && { body: JSON.stringify(body) }), headers: { "x-forwarded-for": crypto.randomUUID() },
  });
  const params = <Ids extends object>(ids: Ids) => ({ params: Promise.resolve(ids) });
  const api = {
    projects: async (): Promise<ApiProjectSummary[]> => (await answer(await listProjects())).body.projects,
    project: async (id: string): Promise<ApiProject> => (await answer(await readProject(request("GET"), params({ id })))).body.project,
    defaults: async (id: string) => (await answer(await readProject(request("GET"), params({ id })))).body.defaults,
    create: async (body: object) => answer(await postProject(request("POST", body))),
    update: async (id: string, body: object) => answer(await patchProject(request("PATCH", body), params({ id }))),
    remove: async (id: string) => answer(await deleteProject(request("DELETE"), params({ id }))),
    addProduct: async (id: string, body: object) => answer(await postProduct(request("POST", body), params({ id }))),
    updateProduct: async (id: string, productId: string, body: object) =>
      answer(await patchProduct(request("PATCH", body), params({ id, productId }))),
    removeProduct: async (id: string, productId: string) =>
      answer(await deleteProduct(request("DELETE"), params({ id, productId }))),
    addCost: async (id: string, body: object) => answer(await postCost(request("POST", body), params({ id }))),
    updateCost: async (id: string, costId: string, body: object) =>
      answer(await patchCost(request("PATCH", body), params({ id, costId }))),
    removeCost: async (id: string, costId: string) => answer(await deleteCost(request("DELETE"), params({ id, costId }))),
    pay: async (body: object) => answer(await postPayment(request("POST", {
      type: "expense", category: "Project costs", date: "2026-11-10", ...body,
    }))),
    change: async (id: string, body: object) => answer(await patchPayment(request("PATCH", body), params({ id }))),
    attachable: async (query: string) => answer(await listAttachable(request("GET", undefined, `?${query}`))),
    same: async (query: string) => answer(await findSame(request("GET", undefined, `?${query}`))),
  };
  const refuses = async (attempt: Promise<{ status: number; body: { error?: string } }>, message: RegExp, status = 400) => {
    const refused = await attempt;
    assert.equal(refused.status, status, JSON.stringify(refused.body));
    assert.match(refused.body.error!, message);
  };
  const newProject = async (body: object = {}) => {
    const created = await api.create({ name: `Job ${crypto.randomUUID()}`, ...body });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.id as string;
  };
  const newCost = async (projectId: string, body: object = {}) => {
    const added = await api.addCost(projectId, { group: "other", name: "Testing", plannedAmount: 100, ...body });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    return added.body.id as string;
  };

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, viewer].map((id) => ({ id, name: "Person", email: `projects-${id}@example.com` })));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": workspaceId }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });

  after(async () => {
    mock.restoreAll();
    for (const id of [owner, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  it("gives the approved figures for all eight mockup projects once they are saved and read back", async () => {
    await books();
    const examples = Object.values(exampleProjects());
    for (const example of examples) await saveExampleProject(workspaceId, example);
    const saved = new Map((await api.projects()).map((row) => [row.name, row]));
    for (const example of examples) {
      const { id: _id, client_id: _client, ...expected } = projectsService.summarise(example);
      const { id, client_id: _savedClient, ...actual } = saved.get(example.name)!;
      assert.deepEqual(actual, expected);
      // Everything else on the page comes from the same function, so compare that too.
      const strip = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) =>
        ["cost", "product"].includes(key) && item && "id" in item ? item.name : item));
      assert.deepEqual(strip(projectProfit(await api.project(id))), strip(projectProfit(example)), example.name);
    }
    const hdmi = saved.get("HDMI TV stick")!;
    assert.deepEqual(
      [hdmi.expected_profit, hdmi.client_to_pay_with_vat, hdmi.you_to_pay_with_vat, hdmi.received_less_spent],
      [3175.6, 8640, 7334.4, 1956],
    );
    const { vat } = (await answer(await readVat())).body;
    assert.deepEqual(vat.projects, { to_receive: 3026, to_reclaim: 1354 });
  });

  it("changes no total in Reports, and never reaches the client's statement or totals", async () => {
    await books();
    const client = await clients.create(workspaceId, { name: "Brightwater Hotels" });
    const first = await newProject({ clientId: client.id });
    const second = await newProject();
    const cost = await newCost(first);
    const otherCost = await newCost(second);
    const spent = (await api.pay({ amount: 80, payee: "Secret supplier" })).body.id;
    const received = (await api.pay({ type: "income", category: "Sales", amount: 300, vatAmount: 50 })).body.id;
    const reports = async () => {
      const { ...totals } = await getAnalytics(workspaceId, "custom", autumn);
      return totals;
    };
    const before = await reports();
    assert.ok(before.totalExpenses === 80 && before.totalIncome === 250);
    for (const [id, place] of [
      [spent, { projectId: first, projectCostId: cost }],
      [received, { projectId: first }],
      [spent, { projectId: second, projectCostId: otherCost }],
      [received, { projectId: second }],
      [spent, { projectId: first, projectCostId: cost }],
      [received, { projectId: first }],
    ] as const) {
      assert.equal((await api.change(id, place)).status, 200);
      assert.deepEqual(await reports(), before);
    }
    const [rollup] = await clients.listWithRollups(workspaceId);
    assert.deepEqual([rollup.fronted, rollup.received, rollup.notYetRecovered], [0, 0, 0]);
    const statement = await clients.getStatementData(workspaceId, client.id);
    assert.deepEqual([statement.rows, statement.totalFronted, statement.totalReceived], [[], 0, 0]);
    const page = (await answer(await readClient(request("GET"), params({ id: client.id })))).body;
    assert.deepEqual(page.projects.map((row: ApiProjectSummary) => row.id), [first]);
    assert.equal(page.activity_total, 0);

    for (const id of [spent, received]) assert.equal((await api.change(id, { projectId: null })).status, 200);
    assert.deepEqual(await reports(), before);
    assert.deepEqual((await api.project(first)).payments, []);
    assert.equal((await api.remove(first)).status, 200);
    assert.deepEqual(await reports(), before);
  });

  it("takes the client tag off a payment that joins, and refuses to put one back", async () => {
    await books();
    const client = await clients.create(workspaceId, { name: "Client" });
    const project = await newProject({ clientId: client.id });
    const cost = await newCost(project);
    const { id } = (await api.pay({ amount: 40, clientId: client.id })).body;
    assert.equal((await clients.getWithRollup(workspaceId, client.id)).fronted, 40);
    assert.equal((await api.attachable("type=expense")).body.payments[0].client_name, "Client");
    const { transaction } = (await api.change(id, { projectId: project, projectCostId: cost })).body as { transaction: ApiTransaction };
    assert.deepEqual([transaction.client_id, transaction.project_id, transaction.project_cost_id], [null, project, cost]);
    assert.equal((await clients.getWithRollup(workspaceId, client.id)).fronted, 0);
    await refuses(api.change(id, { clientId: client.id }), /takes its client from the project/);
    await refuses(api.pay({ amount: 5, clientId: client.id, projectId: project, projectCostId: cost }), /takes its client/);
    assert.equal((await api.change(id, { clientId: client.id, projectId: null })).status, 200, "it can go back");
  });

  it("records a new cost with its first payment, or neither", async () => {
    await books();
    const project = await newProject();
    const newProjectCost = { group: "other", name: "Barcode labels", ...plusVat };
    const added = await api.pay({ amount: 12, vatAmount: 2, projectId: project, newProjectCost });
    assert.equal(added.status, 201);
    let { costs, payments } = await api.project(project);
    assert.deepEqual(costs.map(({ name, group, planned_amount, vat_mode }) => [name, group, planned_amount, vat_mode]), [
      ["Barcode labels", "other", 0, "plus"],
    ]);
    assert.equal(payments[0].cost_id, costs[0].id);
    assert.equal(added.body.transaction.project_cost_id, costs[0].id);

    await refuses(api.pay({ amount: 0.001, vatAmount: 5, projectId: project, newProjectCost }), /VAT cannot be more/);
    await refuses(api.pay({ amount: 5, projectId: project, projectCostId: costs[0].id, newProjectCost }), /not both/);
    await refuses(api.pay({ amount: 5, projectId: project }), /Choose what this payment was for/);
    await refuses(api.pay({ amount: 5, newProjectCost }), /Choose the project/);
    ({ costs, payments } = await api.project(project));
    assert.deepEqual([costs.length, payments.length], [1, 1]);
  });

  it("works out what is left of a dollar order in dollars", async () => {
    await books();
    const project = await newProject({
      product: {
        name: "HDMI TV stick", quantity: 500, unitPrice: 24, ...plusVat,
        supplier: { unitPrice: 13.75, currency: "USD", rate: 0.8 },
      },
    });
    const [supplier] = (await api.project(project)).costs;
    await api.pay({
      amount: 1730, originalCurrency: "USD", originalAmount: 2062.5, feeAmount: 11.25,
      projectId: project, projectCostId: supplier.id,
    });
    const [row] = await api.projects();
    assert.deepEqual([row.you_to_pay_with_vat, row.expected_cost], [3850, 5580]);
  });

  it("keeps the rules on what a payment can join", async () => {
    await books();
    const project = await newProject();
    const cost = await newCost(project);
    const elsewhere = await newCost(await newProject());
    const place = { projectId: project, projectCostId: cost };
    await refuses(api.pay({ type: "giving", amount: 5, ...place }), /Giving cannot belong/);
    await refuses(api.pay({ amount: 5, vatSettlement: true, ...place }), /HMRC cannot belong/);
    await refuses(api.pay({ amount: 5, projectId: project, projectCostId: elsewhere }), /Cost not found/, 404);
    await refuses(api.pay({ amount: 5, projectId: crypto.randomUUID(), projectCostId: cost }), /Project not found/, 404);

    const { id } = (await api.pay({ amount: 60, ...place })).body;
    await refuses(api.change(id, { type: "giving" }), /Giving cannot belong/);
    await refuses(api.change(id, { vatSettlement: true }), /HMRC cannot belong/);
    await refuses(api.change(id, { projectId: (await api.projects())[0].id, projectCostId: cost }), /Cost not found/, 404);
    assert.equal(await findPossibleHmrcPayment(workspaceId, { type: "expense", amount: 60, date: "2026-11-10" }), null);
    assert.equal((await api.change(id, { notes: "Paid by card" })).body.transaction.project_cost_id, cost, "other edits leave it");

    const refund = (await api.pay({ type: "income", category: "Refunds", amount: 20, ...place })).body.id;
    const [row] = (await api.projects()).filter((item) => item.id === project);
    assert.deepEqual([row.received_less_spent, row.expected_cost], [-40, 100]);
    await refuses(api.removeCost(project, cost), /Payments are recorded on this cost/);
    await refuses(api.change(refund, { type: "expense", projectCostId: null }), /Choose what this payment was for/);
    for (const payment of [id, refund]) {
      assert.equal((await deletePayment(request("DELETE"), params({ id: payment }))).status, 200);
    }
    assert.equal((await api.removeCost(project, cost)).status, 200);
  });

  it("keeps payments when the project goes", async () => {
    await books();
    const project = await newProject({ product: { name: "Work", quantity: 1, unitPrice: 100, ...plusVat } });
    const cost = await newCost(project);
    const { id } = (await api.pay({ amount: 12, vatAmount: 2, projectId: project, projectCostId: cost })).body;
    assert.equal((await api.remove(project)).status, 200);
    const [row] = (await answer(await listPayments(request("GET")))).body.transactions as ApiTransaction[];
    assert.deepEqual([row.id, row.vat_amount, row.project_id, row.project_cost_id], [id, 2, null, null]);
    assert.equal((await readProject(request("GET"), params({ id: project }))).status, 404);
  });

  it("does not count a payment both on a project and through an outgoing billed to a client", async () => {
    await books();
    const client = await clients.create(workspaceId, { name: "Client" });
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const billed = await recurring.create(workspaceId, {
      name: "Hosting", amount: 30, dayOfMonth: 5, category: "Hosting", clientId: client.id, rebillMode: "at_cost",
    });
    const project = await newProject();
    const place = { projectId: project, projectCostId: await newCost(project) };
    const { transactionId } = await settle(workspaceId, { action: "mark-paid", occurrenceId: `recurring-money:${billed.id}:${month}` });
    await refuses(api.change(transactionId, place), /already counts there/);
    assert.deepEqual((await api.attachable("type=expense")).body.payments, []);

    const { id } = (await api.pay({ amount: 30, ...place })).body;
    await assert.rejects(
      settle(workspaceId, { action: "match", occurrenceId: `recurring-money:${billed.id}:${month}`, transactionId: id }), /would count twice/,
    );
    const own = await recurring.create(workspaceId, {
      name: "Own", amount: 30, dayOfMonth: 5, category: "Hosting",
    });
    await settle(workspaceId, { action: "match", occurrenceId: `recurring-money:${own.id}:${month}`, transactionId: id });
    await assert.rejects(
      recurring.update(workspaceId, own.id, { clientId: client.id, rebillMode: "at_cost" }), /is on a project/,
    );
  });

  it("does not let billing an outgoing slip past a payment that is joining a project", async () => {
    await books();
    const client = await clients.create(workspaceId, { name: "Client" });
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const own = await recurring.create(workspaceId, { name: "Own", amount: 30, dayOfMonth: 5, category: "Hosting" });
    const { transactionId } = await settle(workspaceId, { action: "mark-paid", occurrenceId: `recurring-money:${own.id}:${month}` });
    const projectId = await newProject();
    const projectCostId = await newCost(projectId);
    let billing!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await lockWorkspaceLedger(tx, workspaceId);
      billing = recurring.update(workspaceId, own.id, { clientId: client.id, rebillMode: "at_cost" })
        .then(() => "saved", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.update(transactions).set({ projectId, projectCostId }).where(eq(transactions.id, transactionId));
    });
    assert.match(String(await billing), /is on a project/);
  });

  it("does not delete a project's payment when the outgoing it paid is undone", async () => {
    await books();
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const own = await recurring.create(workspaceId, { name: "Own", amount: 30, dayOfMonth: 5, category: "Hosting" });
    const occurrenceId = `recurring-money:${own.id}:${month}`;
    const { transactionId } = await settle(workspaceId, { action: "mark-paid", occurrenceId });
    const project = await newProject();
    assert.equal((await api.change(transactionId, { projectId: project, projectCostId: await newCost(project) })).status, 200);
    await assert.rejects(settle(workspaceId, { action: "unmatch", occurrenceId, transactionId }), /Take it off the project first/);
    assert.equal((await api.project(project)).payments.length, 1);
    assert.equal((await api.change(transactionId, { projectId: null })).status, 200);
    await settle(workspaceId, { action: "unmatch", occurrenceId, transactionId });
  });

  it("offers payments that are not on a project, and one of the same amount within a week", async () => {
    await books();
    const project = await newProject();
    const place = { projectId: project, projectCostId: await newCost(project) };
    const near = (await api.pay({ amount: 150, date: "2026-11-03", payee: "Northfold Networks" })).body.id;
    await api.pay({ amount: 150, date: "2026-11-02" });
    await api.pay({ amount: 90, date: "2026-11-10", ...place });
    await api.pay({ amount: 70, vatSettlement: true });
    await api.pay({ type: "income", amount: 150, category: "Sales" });
    const listed = (await api.attachable("type=expense")).body.payments as ApiAttachablePayment[];
    assert.deepEqual(listed.map(({ amount, date }) => [amount, date]), [[150, "2026-11-03"], [150, "2026-11-02"]]);
    assert.equal((await api.attachable("type=expense&search=northfold")).body.payments.length, 1);
    assert.equal((await api.same("type=expense&amount=150&date=2026-11-10")).body.payment.id, near);
    assert.equal((await api.same("type=expense&amount=150&date=2026-11-11")).body.payment, null);
    assert.equal((await api.same("type=expense&amount=90&date=2026-11-10")).body.payment, null);
    assert.equal((await api.attachable("type=giving")).status, 400);
  });

  it("starts the forms with the categories and account used last", async () => {
    await books();
    const project = await newProject();
    const samples = await newCost(project, { group: "samples" });
    assert.deepEqual(await api.defaults(project), { account_id: null, categories: {} });
    await api.pay({ amount: 5, category: "Old", projectId: project, projectCostId: samples });
    await api.pay({ amount: 5, category: "Samples", projectId: project, projectCostId: samples });
    await api.pay({ type: "income", amount: 5, category: "Refunds", projectId: project, projectCostId: samples });
    await api.pay({ type: "income", amount: 5, category: "Sales", projectId: project });
    assert.deepEqual((await api.defaults(await newProject())).categories, { samples: "Samples", sale: "Sales" });
  });

  it("does not suggest that a client paid into the account suppliers are paid from", async () => {
    await books();
    const account = (name: string) => financialAccounts.create(workspaceId, {
      name, accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-10-01",
    });
    const bank = await account("Business account");
    const wise = await account("Wise pounds");
    const project = await newProject();
    const place = { projectId: project, projectCostId: await newCost(project) };
    await api.pay({ amount: 5, accountId: wise.id, ...place });
    let defaults = await api.defaults(project);
    assert.deepEqual([defaults.account_id, defaults.sale_account_id], [wise.id, undefined]);
    await api.pay({ type: "income", amount: 5, category: "Sales", projectId: project, accountId: bank.id });
    await api.pay({ type: "income", amount: 1, category: "Refunds", accountId: wise.id, ...place });
    defaults = await api.defaults(project);
    assert.deepEqual([defaults.account_id, defaults.sale_account_id], [wise.id, bank.id]);
  });

  it("checks names, prices, shares and currencies", async () => {
    await books();
    const project = await newProject({ name: "HDMI TV stick" });
    await refuses(api.create({ name: "hdmi tv STICK" }), /already have a project with this name/, 409);
    await refuses(api.update(await newProject(), { name: "HDMI TV stick" }), /already have a project/, 409);
    const product = { name: "Stick", quantity: 2, unitPrice: 1.2345, ...plusVat };
    await refuses(api.addProduct(project, { ...product, quantity: 1.5 }), /whole number/);
    await refuses(api.addProduct(project, { ...product, unitPrice: 1.23456 }), /4 decimal places/);
    await refuses(api.addProduct(project, { ...product, supplier: { unitPrice: 1, currency: "USD" } }), /rate you expect/);
    await refuses(api.addProduct(project, { ...product, supplier: { unitPrice: 1, currency: "GBP", rate: 1 } }), /already uses GBP/);
    await refuses(
      api.addProduct(project, { ...product, supplier: { unitPrice: 1, currency: "USD", rate: 0.8, ...plusVat } }), /no UK VAT/,
    );
    await newCost(project, { group: "partners", name: "Ama", plannedAmount: 0, shareBasisPoints: 6000 });
    const esi = await newCost(project, { group: "partners", name: "Esi", plannedAmount: 0, shareBasisPoints: 4000 });
    const share = { group: "partners", name: "Esi", shareBasisPoints: 4001 };
    await refuses(api.addCost(project, { ...share, shareBasisPoints: 100 }), /add up to 101%/);
    await refuses(api.updateCost(project, esi, share), /add up to 100.01%/);
    assert.equal((await api.updateCost(project, esi, { ...share, shareBasisPoints: 3000 })).status, 200);
    await refuses(api.addCost(project, { ...share, group: "other", shareBasisPoints: 100 }), /Only a partner/);
    await refuses(
      api.addCost(project, { group: "shipping", name: "Duty", plannedAmount: 10, vatMode: "amount", plannedVatAmount: 11 }),
      /VAT cannot be more/,
    );
    assert.equal((await getCurrencyStatus(owner, workspaceId)).locked, true);
  });

  it("changes a product and its supplier price together", async () => {
    await books();
    const supplier = { unitPrice: 8, currency: "USD", rate: 0.8 };
    const project = await newProject({ product: { name: "Smart plug", quantity: 100, supplier } });
    let { products: [product], costs: [price] } = await api.project(project);
    assert.equal((await api.projects())[0].is_priced, false);
    await refuses(api.updateCost(project, price.id, { group: "other", name: "Moved" }), /what you are selling/);
    await refuses(api.removeCost(project, price.id), /what you are selling/);

    const body = { name: "Smart plug v2", quantity: 120, unitPrice: 15, ...plusVat, supplier: { unitPrice: 7, ...plusVat } };
    assert.equal((await api.updateProduct(project, product.id, body)).status, 200);
    ({ products: [product], costs: [price] } = await api.project(project));
    assert.deepEqual([product.quantity, product.unit_price, product.vat_mode], [120, 15, "plus"]);
    assert.deepEqual(
      [price.name, price.product_id, price.planned_amount, price.planned_currency, price.vat_mode],
      ["Smart plug v2", product.id, 7, null, "plus"],
    );
    const { id } = (await api.pay({ amount: 5, projectId: project, projectCostId: price.id })).body;
    await refuses(api.updateProduct(project, product.id, { ...body, supplier: null }), /Payments are recorded/);
    await refuses(api.removeProduct(project, product.id), /Payments are recorded/);
    await api.change(id, { projectId: null });
    assert.equal((await api.removeProduct(project, product.id)).status, 200);
    assert.deepEqual((await api.project(project)).costs, []);
  });

  it("finishes, cancels and reopens, and closes a cost that needs no more", async () => {
    await books();
    const project = await newProject({ product: { name: "Work", quantity: 1, unitPrice: 100, ...noVat } });
    const cost = await newCost(project);
    assert.equal((await api.updateCost(project, cost, { isFinal: true })).status, 200);
    assert.equal((await api.projects())[0].you_to_pay_with_vat, 0);
    assert.equal((await api.project(project)).costs[0].planned_amount, 100, "the plan stays");
    for (const status of ["finished", "cancelled", "active"]) {
      assert.equal((await api.update(project, { status })).status, 200);
      const [row] = await api.projects();
      assert.deepEqual([row.status, row.client_to_pay_with_vat], [status, status === "cancelled" ? 0 : 100]);
    }
    await refuses(api.update(project, { status: "lost" }), /./);
  });

  it("works with VAT off, and keeps VAT on once a price uses it", async () => {
    await books({ vat: false });
    const project = await newProject({ product: { name: "Work", quantity: 2, unitPrice: 50, supplier: { unitPrice: 10 } } });
    const [row] = await api.projects();
    assert.deepEqual([row.expected_profit, row.client_to_pay_with_vat, row.client_to_pay_vat], [80, 100, 0]);
    await refuses(api.addCost(project, { group: "other", name: "Testing", plannedAmount: 5, ...plusVat }), /Turn on VAT/);
    assert.equal((await answer(await readVat())).body.vat, null);

    await updateVatSettings(owner, workspaceId, { startDate: "2026-10-01" });
    const cost = await newCost(project, plusVat);
    assert.equal((await answer(await readVat())).body.vat.can_turn_off, false);
    await assert.rejects(updateVatSettings(owner, workspaceId, { startDate: null }), /a project price uses it/);
    await api.removeCost(project, cost);
    await newProject({ product: { name: "Not priced yet", quantity: 1, unitPrice: null, ...plusVat } });
    assert.equal((await answer(await readVat())).body.vat.can_turn_off, true);
  });

  it("keeps a workspace out of a currency its prices are in", async () => {
    await books({ vat: false });
    await newProject({ product: { name: "Stick", quantity: 1, supplier: { unitPrice: 1, currency: "USD", rate: 0.8 } } });
    assert.deepEqual((await getCurrencyStatus(owner, workspaceId)).usedInPayments, ["USD"]);
    await assert.rejects(correctCurrencyLabel(owner, workspaceId, { currency: "USD" }), /project prices here are in USD/);
    assert.equal((await correctCurrencyLabel(owner, workspaceId, { currency: "EUR" })).currency, "EUR");
  });

  it("lets a viewer read everything and change nothing", async () => {
    await books();
    const project = await newProject({ product: { name: "Work", quantity: 1, unitPrice: 100, ...plusVat } });
    const cost = await newCost(project);
    const { products: [product] } = await api.project(project);
    const { id } = (await api.pay({ amount: 5 })).body;
    const before = await api.project(project);
    actor = viewer;
    try {
      assert.deepEqual(await api.project(project), before);
      assert.equal((await api.projects()).length, 1);
      assert.equal((await api.attachable("type=expense")).status, 200);
      for (const attempt of [
        api.create({ name: "Mine" }), api.update(project, { status: "finished" }), api.remove(project),
        api.addProduct(project, { name: "More", quantity: 1 }), api.removeProduct(project, product.id),
        api.updateProduct(project, product.id, { name: "More", quantity: 1 }),
        api.addCost(project, { group: "other", name: "More" }), api.removeCost(project, cost),
        api.updateCost(project, cost, { isFinal: true }),
        api.change(id, { projectId: project, projectCostId: cost }),
      ]) await refuses(attempt, /Unauthorized/, 401);
    } finally {
      actor = owner;
    }
    assert.deepEqual(await api.project(project), before);
  });

  it("keeps workspaces apart", async () => {
    await books();
    const theirs = await newProject({ product: { name: "Work", quantity: 1, unitPrice: 100, ...plusVat } });
    const theirCost = await newCost(theirs);
    const { products: [theirProduct] } = await api.project(theirs);
    const theirClient = await clients.create(workspaceId, { name: "Theirs" });
    await books();
    const mine = await newProject();
    assert.deepEqual((await api.projects()).map((row) => row.id), [mine]);
    for (const attempt of [
      api.update(theirs, { name: "Taken" }), api.remove(theirs), api.addCost(theirs, { group: "other", name: "Extra" }),
      api.removeCost(theirs, theirCost), api.removeCost(mine, theirCost), api.updateCost(mine, theirCost, { isFinal: true }),
      api.addProduct(theirs, { name: "Extra", quantity: 1 }), api.removeProduct(mine, theirProduct.id),
      api.update(mine, { clientId: theirClient.id }), api.create({ name: "Other", clientId: theirClient.id }),
      api.pay({ amount: 5, projectId: theirs, projectCostId: theirCost }),
      api.pay({ amount: 5, projectId: mine, projectCostId: theirCost }),
    ]) await refuses(attempt, /not found/, 404);
  });

  it("goes with the workspace export, and with the workspace", async () => {
    await books();
    const project = await newProject({
      product: { name: "Work", quantity: 1, unitPrice: 100, ...plusVat, supplier: { unitPrice: 5, ...plusVat } },
    });
    const [cost] = (await api.project(project)).costs;
    await api.pay({ amount: 5, projectId: project, projectCostId: cost.id });
    const { version, data } = await createWorkspaceExport(workspaceId);
    assert.equal(version, 11);
    assert.deepEqual([data.projects.length, data.projectProducts.length, data.projectCosts.length], [1, 1, 1]);
    const [exported] = data.transactions as (typeof transactions.$inferSelect)[];
    assert.deepEqual([exported.projectId, exported.projectCostId], [project, cost.id]);
    await workspaces.remove(owner, workspaceId);
    assert.deepEqual(await db.select().from(projects).where(eq(projects.id, project)), []);
    assert.deepEqual(await db.select().from(projectCosts).where(eq(projectCosts.id, cost.id)), []);
  });

  it("stores no payment with both a project and a client, whatever writes it", async () => {
    await books();
    const client = await clients.create(workspaceId, { name: "Client" });
    const project = await newProject();
    const payment = await ledger.create(workspaceId, {
      type: "expense", amount: 5, category: "Costs", date: "2026-11-10", clientId: client.id,
    });
    await assert.rejects(db.update(transactions).set({ projectId: project }).where(eq(transactions.id, payment.id)));
  });
});
