import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as getClient } from "@/app/api/clients/[id]/route";
import { GET as getStatement } from "@/app/api/clients/[id]/statement.pdf/route";
import { GET as listClients } from "@/app/api/clients/route";
import { PATCH as patchInvoice } from "@/app/api/invoices/[id]/route";
import { GET as getInvoices, POST as postInvoice } from "@/app/api/invoices/route";
import { db } from "@/db/client";
import { invoices as invoiceRows, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { getAnalytics } from "./analytics";
import * as clients from "./clients";
import * as invoices from "./invoices";
import { getNetWorthSummary } from "./net-worth";
import * as projects from "./projects";
import * as ledger from "./transactions";
import { chooseVatBasis, updateVatSettings } from "./vat";
import { getVatByQuarter } from "./vat-by-quarter";
import * as workspaces from "./workspaces";

const plus = { rebillVatMode: "plus", rebillVatRateBasisPoints: 2000 };
const party = "Brightwater Hotels";
const sent = { direction: "sent", party, issueDate: "2026-11-10" };
const note = { ...sent, number: "CN-1", issueDate: "2026-12-10", amount: 24, vatAmount: 4 };

describe("credit notes and what a client owes", { skip: !process.env.DATABASE_URL }, () => {
  const owner = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let current: string;

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, viewer].map((id) => ({ id, name: "Person", email: `credits-${id}@example.com` })));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": current }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });
  after(async () => {
    mock.restoreAll();
    for (const id of [owner, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  async function books() {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    await db.insert(workspaceMemberships).values({ workspaceId: id, userId: viewer, role: "viewer" });
    await updateVatSettings(owner, id, { startDate: "2026-10-01", openingBalance: 0, basis: "invoices" });
    current = id;
    actor = owner;
    return { w: id, client: (await clients.create(id, { name: party })).id };
  }
  const spend = (w: string, amount: number, date: string, rest: object = {}) =>
    ledger.create(w, { type: "expense", category: "Travel", payee: party, amount, date, ...rest } as never);
  const receive = (w: string, amount: number, date: string, rest: object = {}) =>
    ledger.create(w, { type: "income", category: "Sales", payee: party, amount, date, ...rest } as never);

  /** The two costs in the example, billed plus VAT on invoices of £120.00 and £60.00. */
  async function billed({ linked = true } = {}) {
    const { w, client } = await books();
    for (const amount of [100, 50]) await spend(w, amount, "2026-11-02", { clientId: client, vatAmount: 0, ...plus });
    const clientId = linked ? client : null;
    const one = await invoices.create(w, { ...sent, number: "1", amount: 120, vatAmount: 20, clientId });
    const two = await invoices.create(w, { ...sent, number: "2", amount: 60, vatAmount: 10, clientId });
    return { w, client, one, two, credit: { ...note, creditsInvoiceId: one, billedCostsAmount: 24 } };
  }

  /** What is due and what you owe them, once the page, the list and the statement agree. */
  async function due(w: string, client: string) {
    const rollup = await clients.getWithRollup(w, client);
    const statement = await clients.getStatementData(w, client);
    assert.deepEqual(
      [statement.totalExpected, statement.totalCredited, statement.totalRefunded, statement.totalReceived,
        statement.totalFronted, statement.outstanding, statement.owedBack],
      [rollup.expectedRecovery, rollup.credited, rollup.refunded, rollup.received,
        rollup.fronted, rollup.notYetRecovered, rollup.owedBack],
      "the statement says what the client page says",
    );
    assert.equal(statement.rows.at(-1)?.runningBalance ?? 0, statement.closingBalance);
    return [rollup.notYetRecovered, rollup.owedBack];
  }
  const vatOwed = async (w: string) => (await getVatByQuarter(w, "2026-12-24"))!.owed;
  const find = async (w: string, id: string) => (await invoices.list(w)).invoices.find((row) => row.id === id)!;
  const lines = async (w: string, client: string, range?: { from?: string; to?: string }) => {
    const statement = await clients.getStatementData(w, client, range);
    return {
      opening: statement.openingBalance,
      closing: statement.closingBalance,
      rows: statement.rows.filter(({ kind }) => kind === "credit_note" || kind === "refund")
        .map(({ date, description, credit, refund, runningBalance }) => [date, description, credit, refund, runningBalance]),
    };
  };

  it("asks for £66.00 after the credit note in the example, then nothing, and counts VAT once", async () => {
    const { w, client, one, two, credit } = await billed();
    const read = async () => [await vatOwed(w), ...await due(w, client)];
    assert.deepEqual(await read(), [30, 180, 0]);
    const pay = (amount: number, first: number, second: number) => receive(w, amount, "2026-11-20", {
      clientId: client, invoiceMatches: [{ invoiceId: one, amount: first }, { invoiceId: two, amount: second }],
    });
    await pay(90, 60, 30);
    assert.deepEqual(await read(), [30, 90, 0]);
    const elsewhere = async () => JSON.parse(JSON.stringify([
      await getAnalytics(w, "custom", { startDate: "2026-01-01", endDate: "2026-12-31" }), await getNetWorthSummary(w),
    ]));
    const before = await elsewhere();
    await invoices.create(w, credit);
    assert.deepEqual(await read(), [26, 66, 0]);
    assert.deepEqual(await elsewhere(), before, "a credit note is not money");
    const { rows, totalVat, totalCreditedVat } = await clients.getStatementData(w, client);
    assert.deepEqual(
      rows.map(({ date, description, note: about, charge, credit: off, vat, payment, runningBalance }) =>
        [date, description, about, charge, off, vat ?? null, payment, runningBalance]).slice(2),
      [
        ["2026-11-20", "Payment received (Sales)", null, 0, 0, null, 90, 90],
        ["2026-12-10", "Credit note CN-1", "invoice 1", 0, 24, 4, 0, 66],
      ],
    );
    assert.deepEqual([totalVat, totalCreditedVat], [30, 4]);
    await pay(66, 36, 30);
    assert.deepEqual(await read(), [26, 0, 0]);
  });

  for (const when of ["before", "after"] as const) {
    it(`lowers what is owed only by what was not paid back, ${when} the client has paid`, async () => {
      const { w, client, credit } = await billed();
      if (when === "after") await receive(w, 180, "2026-11-20", { clientId: client });
      const total = when === "after" ? 0 : 180;
      const expected = (off: number) => (when === "after" ? [0, off] : [total - off, 0]);
      const id = await invoices.create(w, credit);
      assert.deepEqual(await due(w, client), expected(24), "nothing refunded");
      const part = await spend(w, 10, "2026-12-12", { clientId: client, ...plus });
      await invoices.match(w, id, { paymentIds: [part.id] });
      assert.deepEqual(await due(w, client), expected(14), "part refunded");
      const rest = await spend(w, 14, "2026-12-15");
      await invoices.match(w, id, { paymentIds: [rest.id] });
      assert.deepEqual(await due(w, client), expected(0), "refunded in full, tagged to the client or not");
      assert.deepEqual((await lines(w, client)).rows, [
        ["2026-12-10", "Credit note CN-1", 24, 0, total - 24],
        ["2026-12-12", "Refund for credit note CN-1", 0, 10, total - 14],
        ["2026-12-15", "Refund for credit note CN-1", 0, 14, total],
      ]);
      await invoices.unmatch(w, id, rest.id);
      assert.deepEqual(await due(w, client), expected(14), "a refund taken off counts as not paid back");
    });
  }

  it("carries a credit and its refund into any period", async () => {
    const { w, client, credit } = await billed();
    const id = await invoices.create(w, credit);
    const refund = await spend(w, 10, "2027-01-08", { clientId: client });
    await invoices.match(w, id, { paymentIds: [refund.id] });
    const line = ["2026-12-10", "Credit note CN-1", 24, 0, 156];
    const back = ["2027-01-08", "Refund for credit note CN-1", 0, 10, 166];
    assert.deepEqual(await lines(w, client, { to: "2026-12-09" }), { opening: 0, closing: 180, rows: [] });
    assert.deepEqual(await lines(w, client, { from: "2026-12-10", to: "2026-12-10" }), { opening: 180, closing: 156, rows: [line] });
    assert.deepEqual(await lines(w, client, { from: "2026-12-11", to: "2026-12-31" }), { opening: 156, closing: 156, rows: [] });
    assert.deepEqual(await lines(w, client, { from: "2027-01-01" }), { opening: 156, closing: 166, rows: [back] });
    assert.deepEqual(await lines(w, client, { from: "2027-02-01" }), { opening: 166, closing: 166, rows: [] });
  });

  it("never asks for money paid back before the credit note is dated", async () => {
    const { w, client, credit } = await billed();
    await receive(w, 180, "2026-11-20", { clientId: client });
    const refund = await spend(w, 24, "2026-12-05", { clientId: client });
    await invoices.create(w, { ...credit, paymentIds: [refund.id] });
    assert.deepEqual(await due(w, client), [0, 0]);
    const early = await clients.getStatementData(w, client, { to: "2026-12-06" });
    assert.deepEqual([early.outstanding, early.credit, early.rows.at(-1)!.note, early.rows.at(-1)!.fronted], [0, 0, "Refund", 24]);
  });

  it("leaves the total alone when the credit is for something else", async () => {
    const { w, client, one, credit } = await billed();
    const id = await invoices.create(w, { ...credit, billedCostsAmount: undefined });
    assert.equal((await find(w, id)).billed_costs_amount, null);
    assert.deepEqual(await due(w, client), [180, 0], "nobody has said what it is for");
    await invoices.update(w, id, { ...credit, billedCostsAmount: 0 });
    assert.deepEqual(await due(w, client), [180, 0]);
    await invoices.update(w, id, { ...credit, billedCostsAmount: 10 });
    assert.deepEqual(await due(w, client), [170, 0], "only the part for billed costs");
    assert.equal((await clients.getStatementData(w, client)).rows.find(({ kind }) => kind === "credit_note")!.vat, null);
    const refund = await spend(w, 20, "2026-12-12");
    await invoices.match(w, id, { paymentIds: [refund.id], amounts: { [refund.id]: 14 } });
    assert.deepEqual(await due(w, client), [170, 0], "£10.00 was not paid back");
    await invoices.changeMatch(w, id, refund.id, { amount: 20 });
    assert.deepEqual(await due(w, client), [176, 0], "£4.00 was not paid back");
    const { billedCostsAmount: _, ...unsaid } = credit;
    await invoices.update(w, id, { ...unsaid, number: "CN-2" });
    assert.equal((await find(w, id)).billed_costs_amount, 10, "a change that does not mention it keeps it");
    await assert.rejects(invoices.update(w, id, { ...credit, billedCostsAmount: 24.01 }), /cannot be more than the credit note/);
    await assert.rejects(
      invoices.update(w, one, { ...sent, number: "1", amount: 120, vatAmount: 20, clientId: client, billedCostsAmount: 5 }),
      /Only a credit note/,
    );
  });

  it("says when only part of a credit note and its refund is for billed costs", async () => {
    const { w, client, credit } = await billed();
    const id = await invoices.create(w, { ...credit, billedCostsAmount: 10 });
    const refund = await spend(w, 20, "2026-12-12");
    const notes = async () => (await clients.getStatementData(w, client)).rows
      .filter(({ kind }) => kind === "credit_note" || kind === "refund")
      .map(({ note: about, credit: off, refund: back }) => [about, off, back]);
    const page = async () => (await (await getClient(
      new NextRequest("http://localhost/api"), { params: Promise.resolve({ id: client }) },
    )).json()).credits.map((row: { refunded: number; refunded_billed_costs: number }) => [row.refunded, row.refunded_billed_costs]);
    await invoices.match(w, id, { paymentIds: [refund.id], amounts: { [refund.id]: 14 } });
    assert.deepEqual(await notes(), [["£10.00 of £24.00, invoice 1", 10, 0]], "all of it was for the other work");
    assert.deepEqual(await page(), [[14, 0]]);
    await invoices.changeMatch(w, id, refund.id, { amount: 20 });
    assert.deepEqual(await notes(), [["£10.00 of £24.00, invoice 1", 10, 0], ["£6.00 of £20.00 paid back", 0, 6]]);
    assert.deepEqual(await page(), [[20, 6]]);
    assert.deepEqual(await due(w, client), [176, 0]);
  });

  it("refuses an answer given for another client", async () => {
    const { w, client, one, credit } = await billed();
    const other = (await clients.create(w, { name: "Harbour Cafe" })).id;
    const id = await invoices.create(w, { ...credit, clientId: client });
    await invoices.update(w, one, { ...sent, number: "1", amount: 120, vatAmount: 20, clientId: other });
    await assert.rejects(invoices.update(w, id, { ...credit, clientId: client }), /client on this invoice has changed/);
    await assert.rejects(invoices.create(w, { ...credit, number: "CN-2", clientId: client }), /client on this invoice has changed/);
    assert.deepEqual([await due(w, client), await due(w, other)], [[180, 0], [0, 0]]);
    await invoices.update(w, id, { ...credit, clientId: other });
    assert.equal((await find(w, id)).billed_costs_amount, 24);
  });

  it("keeps a project's price out of the total, and takes the client from the project", async () => {
    const { w, client } = await billed();
    const project = await projects.create(w, { name: "HDMI TV stick", clientId: client });
    const invoice = await invoices.create(w, { ...sent, number: "3", amount: 14400, vatAmount: 2400, projectId: project });
    assert.deepEqual([(await find(w, invoice)).client_id, (await find(w, invoice)).client_name], [client, party]);
    const id = await invoices.create(w, { ...note, creditsInvoiceId: invoice, amount: 1440, vatAmount: 240, billedCostsAmount: 0 });
    assert.deepEqual(await due(w, client), [180, 0]);
    await invoices.update(w, id, { ...note, amount: 1440, vatAmount: 240, billedCostsAmount: 60 });
    assert.deepEqual(await due(w, client), [120, 0], "an invoice for both says how much");

    await projects.remove(w, project);
    assert.deepEqual([(await find(w, invoice)).client_id, (await find(w, id)).client_id], [client, client], "the link outlives the project");
    assert.deepEqual(await due(w, client), [120, 0]);
  });

  it("follows the client of the project, and asks again when that changes", async () => {
    const { w, client } = await billed();
    const other = (await clients.create(w, { name: "Harbour Cafe" })).id;
    const project = await projects.create(w, { name: "HDMI TV stick", clientId: client });
    const invoice = await invoices.create(w, { ...sent, number: "3", amount: 1200, vatAmount: 200, projectId: project });
    const id = await invoices.create(w, { ...note, creditsInvoiceId: invoice, billedCostsAmount: 24 });
    await projects.update(w, project, { name: "TV stick" });
    assert.deepEqual(await due(w, client), [156, 0], "another change leaves it");
    await projects.update(w, project, { clientId: other });
    assert.deepEqual([(await find(w, id)).client_id, (await find(w, id)).billed_costs_amount], [other, null]);
    assert.deepEqual([await due(w, client), await due(w, other)], [[180, 0], [0, 0]]);
  });

  it("links an invoice afterwards, and never by itself", async () => {
    const { w, client, one } = await billed({ linked: false });
    const first = { ...sent, number: "1", amount: 120, vatAmount: 20 };
    await assert.rejects(invoices.create(w, { ...note, creditsInvoiceId: one, billedCostsAmount: 24 }), /Link invoice 1 to a client first/);
    const id = await invoices.create(w, { ...note, creditsInvoiceId: one });
    assert.deepEqual([(await find(w, one)).client_id, await due(w, client)], [null, [180, 0]], "the same name is not a link");
    await invoices.update(w, one, { ...first, clientId: client });
    assert.deepEqual([(await find(w, id)).client_id, await due(w, client)], [client, [180, 0]]);
    await invoices.update(w, id, { ...note, billedCostsAmount: 24 });
    assert.deepEqual(await due(w, client), [156, 0]);
    await invoices.update(w, one, { ...first, clientId: client, vatDate: "2026-11-11" });
    assert.deepEqual(await due(w, client), [156, 0]);
    const other = (await clients.create(w, { name: "Harbour Cafe" })).id;
    await invoices.update(w, one, { ...first, clientId: other });
    assert.deepEqual([(await find(w, id)).billed_costs_amount, await due(w, client), await due(w, other)], [null, [180, 0], [0, 0]]);
  });

  it("names the client of a matched payment, which stops counting for them once its invoice joins a project", async () => {
    const { w, client, one } = await billed({ linked: false });
    const paid = await receive(w, 120, "2026-11-20", { clientId: client });
    await invoices.match(w, one, { paymentIds: [paid.id] });
    assert.deepEqual([(await find(w, one)).payments[0].client_name, await due(w, client)], [party, [60, 0]]);
    const project = await projects.create(w, { name: "HDMI TV stick", clientId: client });
    await invoices.update(w, one, { ...sent, number: "1", amount: 120, vatAmount: 20, projectId: project });
    assert.deepEqual([(await find(w, one)).payments[0].client_name, await due(w, client)], [null, [180, 0]]);
  });

  it("keeps the invoice and forgets the link when the client is deleted", async () => {
    const { w, client, one, credit } = await billed();
    const project = await projects.create(w, { name: "HDMI TV stick", clientId: client });
    const priced = await invoices.create(w, { ...sent, number: "3", amount: 1200, vatAmount: 200, projectId: project });
    const ids = [await invoices.create(w, credit), await invoices.create(w, { ...credit, number: "CN-2", creditsInvoiceId: priced })];
    const other = (await clients.create(w, { name: "Harbour Cafe" })).id;
    const kept = await invoices.create(w, { ...sent, party: "Harbour Cafe", number: "4", amount: 120, vatAmount: 20, clientId: other });
    ids.push(await invoices.create(w, { ...credit, number: "CN-3", creditsInvoiceId: kept }));
    const vat = await vatOwed(w);
    await clients.remove(w, client);
    assert.equal(await vatOwed(w), vat);
    assert.equal((await find(w, one)).client_id, null);
    const rows = await Promise.all(ids.map((id) => find(w, id)));
    assert.deepEqual(rows.map((row) => [row.client_id, row.billed_costs_amount]), [[null, null], [null, null], [other, 24]]);
  });

  it("shows a credit nobody can be paid back for as waiting, not as money owed", async () => {
    const { w, client } = await books();
    const invoice = await invoices.create(w, { ...sent, number: "1", amount: 120, vatAmount: 20, clientId: client });
    await invoices.create(w, { ...note, creditsInvoiceId: invoice, billedCostsAmount: 24 });
    assert.deepEqual(await due(w, client), [0, 0]);
    assert.equal((await clients.getWithRollup(w, client)).overCredited, 24);
    await spend(w, 100, "2026-12-15", { clientId: client, vatAmount: 0, ...plus });
    assert.deepEqual(await due(w, client), [96, 0]);
  });

  it("owes back only what the credit note caused when a client is paid ahead for other work", async () => {
    const { w, client, credit } = await billed();
    await receive(w, 680, "2026-11-20", { clientId: client });
    assert.deepEqual(await due(w, client), [0, 0]);
    await invoices.create(w, credit);
    assert.deepEqual(await due(w, client), [0, 24]);
    assert.equal((await clients.getStatementData(w, client)).credit, 524);
  });

  it("leaves clients out of a supplier's credit note", async () => {
    const { w, client } = await billed();
    const bill = { ...sent, direction: "received", party, number: "S-1", amount: 120, vatAmount: 20 };
    const id = await invoices.create(w, bill);
    await assert.rejects(invoices.create(w, { ...note, creditsInvoiceId: id, billedCostsAmount: 24 }), /supplier's credit note/);
    await invoices.create(w, { ...note, creditsInvoiceId: id });
    assert.deepEqual(await due(w, client), [180, 0]);
    assert.deepEqual(await clients.listCredits(w, client), []);

    const project = await projects.create(w, { name: "HDMI TV stick", clientId: client });
    const cost = await projects.addCost(w, project, { group: "other", name: "Testing", plannedAmount: 100 });
    const onProject = await invoices.create(w, { ...bill, number: "S-2", projectId: project, projectCostId: cost });
    assert.deepEqual([(await find(w, onProject)).client_id, (await find(w, onProject)).client_name], [null, null], "the client did not get it");
  });

  it("says the same however VAT is counted", async () => {
    const { w, client, credit } = await billed();
    await invoices.create(w, credit);
    await chooseVatBasis(owner, w, "payments");
    assert.deepEqual(await due(w, client), [156, 0]);
  });

  it("keeps workspaces apart, and the database refuses what makes no sense", async () => {
    const mine = await billed();
    const theirs = await billed();
    const first = { ...sent, number: "1", amount: 120, vatAmount: 20 };
    await assert.rejects(invoices.update(theirs.w, theirs.one, { ...first, clientId: mine.client }), /not found/);
    await assert.rejects(invoices.create(theirs.w, { ...first, number: "9", clientId: mine.client }), /not found/);
    await invoices.create(mine.w, mine.credit);
    assert.deepEqual([await due(mine.w, mine.client), await due(theirs.w, theirs.client)], [[156, 0], [180, 0]]);
    const set = (id: string, billedCostsAmount: string) =>
      db.update(invoiceRows).set({ billedCostsAmount }).where(eq(invoiceRows.id, id));
    await assert.rejects(set(mine.one, "1"), "not a credit note");
    const id = (await invoices.list(mine.w)).invoices.find(({ credits_invoice_id }) => credits_invoice_id)!.id;
    await assert.rejects(set(id, "24.01"), "more than it");
  });

  it("lets viewers see it and change nothing", async () => {
    const { w, client, one, credit } = await billed();
    const request = (method: string, body?: object) => new NextRequest("http://localhost/api", {
      method, body: body && JSON.stringify(body), headers: { "x-forwarded-for": crypto.randomUUID() },
    });
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const id = await invoices.create(w, credit);
    actor = viewer;
    const page = await (await getClient(request("GET"), params(client))).json();
    assert.deepEqual([page.client.not_yet_recovered, page.client.credited, page.client.owed_back], [156, 24, 0]);
    assert.deepEqual(page.credits, [
      { id, number: "CN-1", invoice_number: "1", date: "2026-12-10", amount: 24, billed_costs_amount: 24, refunded: 0, refunded_billed_costs: 0 },
    ]);
    const { totals } = await (await listClients(request("GET"))).json();
    assert.deepEqual([totals.not_yet_recovered, totals.owed_back], [156, 0]);
    assert.equal((await getStatement(request("GET"), params(client))).status, 200);
    assert.equal((await getInvoices()).status, 200);
    const link = { ...sent, number: "1", amount: 120, vatAmount: 20, clientId: null };
    assert.equal((await patchInvoice(request("PATCH", link), params(one))).status, 401);
    assert.equal((await patchInvoice(request("PATCH", { ...note, billedCostsAmount: 0 }), params(id))).status, 401);
    assert.equal((await postInvoice(request("POST", { ...credit, number: "CN-2", amount: 1, vatAmount: 0, billedCostsAmount: 1 }))).status, 401);
    assert.deepEqual(await due(w, client), [156, 0]);
  });
});
