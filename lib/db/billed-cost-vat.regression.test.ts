import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as getClient } from "@/app/api/clients/[id]/route";
import { PATCH as patchOutgoing } from "@/app/api/recurring-money/[id]/route";
import { GET as listOutgoings, POST as postOutgoing } from "@/app/api/recurring-money/route";
import { GET as getOutgoingOf } from "@/app/api/transactions/[id]/outgoing/route";
import { PATCH as patchPayment } from "@/app/api/transactions/[id]/route";
import { POST as postPayment } from "@/app/api/transactions/route";
import { db } from "@/db/client";
import { users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import * as occurrences from "@/lib/recurring-money-occurrences";
import { recurringMoneyOccurrenceId } from "@/lib/recurring-money-occurrences";
import { getAnalytics } from "./analytics";
import * as clients from "./clients";
import * as invoices from "./invoices";
import { getNetWorthSummary } from "./net-worth";
import * as ledger from "./transactions";
import { updateVatSettings } from "./vat";
import { getVatByQuarter } from "./vat-by-quarter";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const START = "2026-10-01";
const year = { startDate: "2026-01-01", endDate: "2026-12-31" };
const plus = { rebillVatMode: "plus", rebillVatRateBasisPoints: 2000 };
const included = { rebillVatMode: "included", rebillVatRateBasisPoints: 2000 };
const none = { rebillVatMode: "none" };

describe("VAT on costs billed to clients", { skip: !process.env.DATABASE_URL }, () => {
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let current: string;

  const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
  const request = (method: string, body?: object) => new NextRequest("http://localhost/api", {
    method, body: body && JSON.stringify(body), headers: { "x-forwarded-for": crypto.randomUUID() },
  });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const pay = async (body: object) => answer(await postPayment(request("POST", { category: "Travel", ...body })));
  const editPayment = async (id: string, body: object) => answer(await patchPayment(request("PATCH", body), params(id)));
  const addOutgoing = async (body: object) => answer(await postOutgoing(request("POST", { dayOfMonth: 5, ...body })));
  const editOutgoing = async (id: string, body: object) => answer(await patchOutgoing(request("PATCH", body), params(id)));
  const outgoingOf = async (id: string) => (await answer(await getOutgoingOf(request("GET"), params(id)))).body.outgoing;
  const paidVat = async (id: string) => {
    const { body } = await answer(await listOutgoings(request("GET")));
    return (body.items as { id: string; paid_vat: object[] }[]).find((row) => row.id === id)!.paid_vat;
  };

  async function books({ vat = true } = {}) {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type: "business", currency: "GBP" });
    await db.insert(workspaceMemberships).values([
      { workspaceId: id, userId: editor, role: "editor" },
      { workspaceId: id, userId: viewer, role: "viewer" },
    ]);
    if (vat) await updateVatSettings(owner, id, { startDate: START, openingBalance: 0, basis: "invoices" });
    current = id;
    actor = owner;
    const client = await clients.create(id, { name: "Brightwater Hotels" });
    return { w: id, client: client.id };
  }

  const settle = async (w: string, outgoing: string, month: string) => (await occurrences.settle(w, {
    action: "mark-paid", occurrenceId: recurringMoneyOccurrenceId(outgoing, `${month}-01`), paidAt: `${month}-05`,
  })).transactionId!;

  const totals = async (w: string, client: string) => {
    const rollup = await clients.getWithRollup(w, client);
    const statement = await clients.getStatementData(w, client);
    assert.deepEqual(
      [statement.totalFronted, statement.totalExpected, statement.totalVat, statement.totalReceived, statement.outstanding],
      [rollup.fronted, rollup.expectedRecovery, rollup.expectedVat, rollup.received, rollup.notYetRecovered],
      "the statement says what the client page says",
    );
    return [rollup.fronted, rollup.expectedRecovery, rollup.expectedVat, rollup.received, rollup.notYetRecovered, rollup.margin];
  };
  const checks = async (w: string, client: string) => (await clients.getWithRollup(w, client)).vatChecks;
  const vatOwed = async (w: string) => (await getVatByQuarter(w, "2026-12-24"))!.owed;

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, editor, viewer].map((id) => (
      { id, name: "Person", email: `billed-${id}@example.com` }
    )));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": current }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });

  after(async () => {
    mock.restoreAll();
    for (const id of [owner, editor, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  it("bills a tagged expense plus VAT, and counts the VAT once, from the invoice", async () => {
    const { w, client } = await books();
    const ticket = await pay({ type: "expense", amount: 100, date: "2026-11-02", clientId: client, vatAmount: 0, ...plus });
    assert.equal(ticket.status, 201);
    assert.equal(ticket.body.transaction.rebill_vat_mode, "plus");
    assert.deepEqual(await totals(w, client), [100, 120, 20, 0, 120, -100]);
    assert.equal(await vatOwed(w), 0);

    const invoice = await invoices.create(w, {
      direction: "sent", number: "1", issueDate: "2026-11-03", amount: 120, vatAmount: 20, clientId: client, party: "Brightwater Hotels",
    } as never);
    assert.equal(await vatOwed(w), 20);
    for (const [amount, vatAmount, left, margin] of [[50, 8.33, 70, -58.33], [70, 11.67, 0, 0]]) {
      const { body } = await pay({
        type: "income", amount, date: "2026-11-20", category: "Sales", clientId: client, invoiceId: invoice,
      });
      assert.equal(body.transaction.vat_amount, vatAmount);
      const [, , , , owed, kept] = await totals(w, client);
      assert.deepEqual([owed, kept], [left, margin]);
    }
    assert.equal(await vatOwed(w), 20);
  });

  it("keeps invoices, split payments and credit notes apart from what the client owes", async () => {
    const { w, client } = await books();
    for (const amount of [100, 50]) {
      await pay({ type: "expense", amount, date: "2026-11-02", clientId: client, vatAmount: 0, ...plus });
    }
    const sent = { direction: "sent", party: "Brightwater Hotels", issueDate: "2026-11-10" };
    const one = await invoices.create(w, { ...sent, number: "1", amount: 120, vatAmount: 20 });
    const two = await invoices.create(w, { ...sent, number: "2", amount: 60, vatAmount: 10 });
    const receive = (amount: number, matches: [string, number][]) => pay({
      type: "income", amount, date: "2026-11-20", category: "Sales", clientId: client,
      invoiceMatches: matches.map(([invoiceId, part]) => ({ invoiceId, amount: part })),
    });
    const read = async () => [await vatOwed(w), ...await totals(w, client)];
    assert.deepEqual(await read(), [30, 150, 180, 30, 0, 180, -150]);
    await receive(90, [[one, 60], [two, 30]]);
    assert.deepEqual(await read(), [30, 150, 180, 30, 90, 90, -75]);
    await receive(90, [[one, 60], [two, 30]]);
    assert.deepEqual(await read(), [30, 150, 180, 30, 180, 0, 0]);

    const credit = await invoices.create(w, {
      ...sent, number: "CN-1", issueDate: "2026-12-10", amount: 24, vatAmount: 4, creditsInvoiceId: one,
    });
    assert.deepEqual(await read(), [26, 150, 180, 30, 180, 0, 0], "a credit note says nothing about a billed cost");
    const refund = await pay({ type: "expense", amount: 24, date: "2026-12-12", clientId: client, ...plus });
    assert.equal((await totals(w, client))[4], 28.8, "a cost like any other until it is matched");
    await invoices.match(w, credit, { paymentIds: [refund.body.transaction.id] });
    assert.deepEqual(await read(), [26, 174, 180, 30, 180, 0, -20], "a refund is never billed to the client");
    assert.deepEqual(await checks(w, client), { undecided: 0, unchecked: 0, reclaimed: 0 });
    const { rows } = await clients.getStatementData(w, client);
    assert.deepEqual(rows.filter(({ note }) => note === "Refund").map(({ fronted, charge, vat, payment }) => [fronted, charge, vat, payment]), [
      [24, 0, null, 0],
    ]);
  });

  it("bills only the part of a payment that is not a refund, tagged or recurring", async () => {
    const { w, client } = await books();
    const invoice = { direction: "sent", party: "Brightwater Hotels", number: "1", issueDate: "2026-11-10", amount: 1200, vatAmount: 200 };
    const one = await invoices.create(w, invoice);
    const credit = await invoices.create(w, { ...invoice, number: "CN-1", amount: 600, vatAmount: 100, creditsInvoiceId: one });
    const mixed = (await pay({
      type: "expense", amount: 100, date: "2026-11-12", clientId: client, vatAmount: 16.67, ...plus,
    })).body.transaction.id as string;
    assert.deepEqual(await totals(w, client), [100, 100, 16.67, 0, 100, -83.33]);
    await invoices.match(w, credit, { paymentIds: [mixed], amounts: { [mixed]: 40 } });
    assert.deepEqual(await totals(w, client), [100, 60, 10, 0, 60, -83.33]);
    await invoices.changeMatch(w, credit, mixed, { amount: 70 });
    assert.deepEqual(await totals(w, client), [100, 30, 5, 0, 30, -83.33]);
    await invoices.changeMatch(w, credit, mixed, { amount: 100 });
    assert.deepEqual(await totals(w, client), [100, 0, 0, 0, 0, -83.33], "the margin still leaves VAT out");

    const { body } = await addOutgoing({ name: "Instalment", amount: 50, clientId: client, rebillMode: "at_cost", ...plus });
    const settled = await settle(w, body.id, "2028-10");
    assert.equal((await totals(w, client))[4], 60);
    await invoices.match(w, credit, { paymentIds: [settled] });
    assert.deepEqual((await totals(w, client)).slice(0, 5), [150, 0, 0, 0, 0]);
    await settle(w, body.id, "2028-11");
    assert.deepEqual((await totals(w, client)).slice(0, 5), [200, 60, 10, 0, 60], "another month is still billed");
    await invoices.unmatch(w, credit, mixed);
    assert.equal((await totals(w, client))[4], 160, "taken off, it is a cost again");
    assert.deepEqual(await checks(w, client), { undecided: 0, unchecked: 1, reclaimed: 0 });

    const passedOn = (await pay({
      type: "expense", amount: 100, date: "2026-11-13", clientId: client, vatAmount: 10, ...none,
    })).body.transaction.id as string;
    assert.equal((await checks(w, client)).reclaimed, 1);
    await invoices.match(w, credit, { paymentIds: [passedOn], amounts: { [passedOn]: 60 } });
    assert.equal((await checks(w, client)).reclaimed, 0, "its VAT is all in the refund");
  });

  it("changes nothing but the client's figures", async () => {
    const { w, client } = await books();
    const { body } = await pay({ type: "expense", amount: 120, date: "2026-11-02", clientId: client, vatAmount: 20 });
    await pay({ type: "income", amount: 240, date: "2026-11-09", category: "Sales", clientId: client, vatAmount: 40 });
    const elsewhere = async () => JSON.parse(JSON.stringify([
      await getAnalytics(w, "custom", year), await getNetWorthSummary(w), await vatOwed(w),
    ]));
    const before = await elsewhere();
    assert.deepEqual(await totals(w, client), [120, 120, 0, 240, 0, 120], "no choice yet, so as before");
    assert.equal((await editPayment(body.transaction.id, plus)).status, 200);
    assert.deepEqual(await totals(w, client), [120, 120, 20, 240, 0, 100]);
    assert.deepEqual(await elsewhere(), before);
  });

  it("applies an outgoing's choice to payments from then on, unless asked to go back", async () => {
    const { w, client } = await books();
    const { body } = await addOutgoing({
      name: "Hosting", amount: 100, category: "Software", clientId: client, rebillMode: "at_cost",
    });
    const id = body.id as string;
    const first = await settle(w, id, "2028-10");
    assert.deepEqual(await outgoingOf(first), { id, name: "Hosting" });
    assert.deepEqual(await totals(w, client), [100, 100, 0, 0, 100, -100]);

    assert.equal((await editOutgoing(id, plus)).status, 200);
    assert.deepEqual(await totals(w, client), [100, 100, 0, 0, 100, -100], "a month already paid keeps its own");
    assert.deepEqual(await paidVat(id), [{ rebill_vat_mode: null, rebill_vat_rate_basis_points: null, count: 1 }]);
    await settle(w, id, "2028-11");
    assert.deepEqual(await totals(w, client), [200, 220, 20, 0, 220, -200]);

    const other = await clients.create(w, { name: "Harbour Cafe" });
    assert.equal((await editOutgoing(id, { clientId: other.id, rebillMode: "fixed", rebillAmount: 150, ...included })).status, 200);
    assert.deepEqual(await totals(w, client), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(await totals(w, other.id), [200, 330, 30, 0, 330, -200], "moving them does not change their VAT");

    assert.equal((await editOutgoing(id, { ...included, applyVatToPaid: true })).status, 200);
    assert.deepEqual(await totals(w, other.id), [200, 300, 50, 0, 300, -200]);
    assert.deepEqual(await paidVat(id), [{ rebill_vat_mode: "included", rebill_vat_rate_basis_points: 2000, count: 2 }]);

    assert.equal((await editOutgoing(id, { rebillMode: "at_cost" })).status, 200);
    assert.deepEqual(await totals(w, other.id), [200, 240, 40, 0, 240, -200], "a cost has no VAT inside it yet");
    assert.equal((await editOutgoing(id, { rebillVatRateBasisPoints: 500, applyVatToPaid: true })).status, 200);
    assert.deepEqual(await totals(w, other.id), [200, 210, 10, 0, 210, -200]);
    assert.equal((await editOutgoing(id, { rebillMode: "bundled" })).status, 200);
    assert.deepEqual(await totals(w, other.id), [200, 0, 0, 0, 0, -200]);
  });

  it("bills a month paid again after an undo with the VAT chosen since", async () => {
    const { w, client } = await books();
    const { body } = await addOutgoing({ name: "Hosting", amount: 100, clientId: client, rebillMode: "at_cost", ...plus });
    const id = body.id as string;
    const occurrenceId = recurringMoneyOccurrenceId(id, "2028-10-01");
    const first = await settle(w, id, "2028-10");
    await editOutgoing(id, none);
    assert.deepEqual(await totals(w, client), [100, 120, 20, 0, 120, -100]);
    await assert.rejects(updateVatSettings(owner, w, { startDate: null }), /a client's bill adds it/);

    await occurrences.settle(w, { action: "unmatch", occurrenceId, transactionId: first });
    await settle(w, id, "2028-10");
    assert.deepEqual(await totals(w, client), [100, 100, 0, 0, 100, -100]);

    const part = await pay({ type: "expense", amount: 5, date: "2026-11-02" });
    await editOutgoing(id, plus);
    await occurrences.settle(w, { action: "match", occurrenceId, transactionId: part.body.id });
    assert.deepEqual(await totals(w, client), [105, 105, 0, 0, 105, -105], "a month with a payment keeps its own");
  });

  it("says what a client pays each month, or that it waits for the payment", async () => {
    const { client } = await books();
    await addOutgoing({ name: "A", amount: 12, clientId: client, rebillMode: "fixed", rebillAmount: 15, ...plus });
    await addOutgoing({ name: "B", amount: 12, clientId: client, rebillMode: "fixed", rebillAmount: 15, ...included });
    await addOutgoing({ name: "C", amount: 12, clientId: client, rebillMode: "at_cost", ...none });
    await addOutgoing({ name: "D", amount: 12, clientId: client, rebillMode: "at_cost", ...plus });
    const { body } = await answer(await getClient(request("GET"), params(client)));
    const services = (body.services as { name: string; expected_per_cycle: number | null }[])
      .map(({ name, expected_per_cycle }) => [name, expected_per_cycle]).sort();
    assert.deepEqual(services, [["A", 18], ["B", 15], ["C", 12], ["D", null]]);
  });

  it("drops a tagged expense's choice when it no longer fits", async () => {
    const { w, client } = await books();
    const other = await clients.create(w, { name: "Harbour Cafe" });
    const tagged = async () => {
      const { body } = await pay({ type: "expense", amount: 10, date: "2026-11-02", clientId: client, ...plus });
      return body.transaction.id as string;
    };
    const mode = async (id: string) => (await ledger.getById(w, id))!.rebillVatMode;
    for (const change of [{ clientId: other.id }, { clientId: null }, { type: "income" }]) {
      const id = await tagged();
      assert.equal((await editPayment(id, { notes: "Same" })).status, 200);
      assert.equal(await mode(id), "plus");
      assert.equal((await editPayment(id, change)).status, 200);
      assert.equal(await mode(id), null, JSON.stringify(change));
    }
    const id = await tagged();
    assert.equal((await editPayment(id, included)).status, 400, "nothing at cost has VAT inside it");
    await clients.remove(w, client);
    assert.equal(await mode(id), null);
  });

  it("counts what to check first", async () => {
    const { w, client } = await books();
    const cost = { type: "expense", clientId: client };
    await pay({ ...cost, amount: 10, date: "2026-09-30" });
    assert.deepEqual(await checks(w, client), { undecided: 0, unchecked: 0, reclaimed: 0 }, "from before VAT started");
    await pay({ ...cost, amount: 10, date: "2026-10-01" });
    await pay({ type: "income", amount: 10, date: "2026-10-02", category: "Sales", clientId: client });
    assert.deepEqual(await checks(w, client), { undecided: 1, unchecked: 0, reclaimed: 0 });
    await pay({ ...cost, amount: 120, date: "2026-10-03", ...plus });
    await pay({ ...cost, amount: 120, date: "2026-10-03", vatAmount: 20, ...none });
    assert.deepEqual(await checks(w, client), { undecided: 1, unchecked: 2, reclaimed: 1 });
  });

  it("is offered only while VAT is on, and keeps VAT on while a bill adds it", async () => {
    const off = await books({ vat: false });
    const cost = { type: "expense", amount: 100, date: "2026-11-02" };
    for (const refused of [
      await pay({ ...cost, clientId: off.client, ...plus }),
      await addOutgoing({ name: "Hosting", amount: 100, clientId: off.client, rebillMode: "at_cost", ...none }),
    ]) {
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /Turn on VAT in Settings/);
    }
    await pay({ ...cost, clientId: off.client });
    assert.deepEqual(await totals(off.w, off.client), [100, 100, 0, 0, 100, -100]);
    assert.equal((await clients.getStatementData(off.w, off.client)).vatOn, false);

    const { w, client } = await books();
    const turnOff = () => updateVatSettings(owner, w, { startDate: null });
    const { body } = await pay({ ...cost, clientId: client, ...plus });
    await assert.rejects(turnOff(), /a client's bill adds it/);
    await editPayment(body.transaction.id, none);
    await turnOff();
    assert.deepEqual(await totals(w, client), [100, 100, 0, 0, 100, -100]);
  });

  it("is changed by editors, seen by viewers, and kept inside its workspace", async () => {
    const elsewhere = await books();
    const { w, client } = await books();
    const cost = { type: "expense", amount: 100, date: "2026-11-02", clientId: client };
    const { body } = await pay({ ...cost, ...plus });
    const payment = body.transaction.id as string;
    const created = await addOutgoing({ name: "Hosting", amount: 100, clientId: client, rebillMode: "at_cost", ...plus });
    const outgoing = created.body.id as string;
    const settled = await settle(w, outgoing, "2028-11");
    const before = await totals(w, client);

    actor = viewer;
    for (const refused of [
      await pay({ ...cost, ...plus }), await editPayment(payment, none), await editOutgoing(outgoing, none),
    ]) assert.ok([401, 403, 404].includes(refused.status), String(refused.status));
    assert.equal((await outgoingOf(settled)).id, outgoing);
    assert.deepEqual(await totals(w, client), before);

    actor = owner;
    current = elsewhere.w;
    assert.notEqual((await editPayment(payment, none)).status, 200);
    assert.notEqual((await editOutgoing(outgoing, { ...none, applyVatToPaid: true })).status, 200);
    assert.equal(await outgoingOf(settled), null);
    assert.deepEqual(await totals(w, client), before);

    actor = editor;
    current = w;
    assert.equal((await editPayment(payment, none)).status, 200);
    assert.equal((await editOutgoing(outgoing, none)).status, 200);
    const { data } = await createWorkspaceExport(w);
    const exported = (data.transactions as { id: string; rebillVatMode: string | null }[]).find(({ id }) => id === payment);
    assert.equal(exported!.rebillVatMode, "none");
  });
});
