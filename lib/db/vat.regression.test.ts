import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/transactions/[id]/route";
import { GET as listTransactions, POST } from "@/app/api/transactions/route";
import { GET as findHmrc } from "@/app/api/vat/possible-hmrc-payment/route";
import { GET as readVat } from "@/app/api/vat/route";
import { PUT as putWorkspace } from "@/app/api/workspaces/[id]/route";
import { PUT as putCurrency } from "@/app/api/workspaces/[id]/currency/route";
import { PUT as putVat } from "@/app/api/workspaces/[id]/vat/route";
import { GET as listWorkspaces } from "@/app/api/workspaces/route";
import { db } from "@/db/client";
import { financialAccounts, transactions, users, workspaceMemberships } from "@/db/schema";
import { auth } from "@/lib/auth";
import { statementCsv, statementHtml } from "@/lib/transaction-statement";
import { getAnalytics } from "./analytics";
import * as clients from "./clients";
import * as accounts from "./financial-accounts";
import { applyChristianStewardshipPreset, getReserveSummary } from "./stewardship-allocations";
import { getTransactionStatement } from "./transaction-statement";
import * as ledger from "./transactions";
import { getVatPosition, updateVatSettings } from "./vat";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const START = "2026-10-01";
const quarter = { startDate: START, endDate: "2026-12-31" };
const paid = { type: "expense" as const, category: "Costs", date: "2026-11-10" };
const received = { type: "income" as const, category: "Sales", date: "2026-11-10" };

describe("VAT", { skip: !process.env.DATABASE_URL }, () => {
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  let actor = owner;
  let currentWorkspace: string;

  async function books({ vat = true, type = "business" as "business" | "personal", currency = "GBP", opening = 0 } = {}) {
    const { id } = await workspaces.create(owner, { name: `Books ${crypto.randomUUID()}`, type, currency });
    await db.insert(workspaceMemberships).values([
      { workspaceId: id, userId: editor, role: "editor" },
      { workspaceId: id, userId: viewer, role: "viewer" },
    ]);
    if (vat) await updateVatSettings(owner, id, { startDate: START, openingBalance: opening });
    currentWorkspace = id;
    actor = owner;
    return id;
  }

  const as = async <Result>(user: string, work: () => Promise<Result>) => {
    actor = user;
    try {
      return await work();
    } finally {
      actor = owner;
    }
  };
  const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
  const request = (method: string, body: object) => new NextRequest("http://localhost/api", {
    method, body: JSON.stringify(body), headers: { "x-forwarded-for": crypto.randomUUID() },
  });
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const post = async (body: object) => answer(await POST(request("POST", body)));
  const patch = async (id: string, body: object) => answer(await PATCH(request("PATCH", body), params(id)));
  const settings = async (id: string, body: object) => answer(await putVat(request("PUT", body), params(id)));
  const position = async (id: string) => {
    const vat = await getVatPosition(id);
    assert.ok(vat);
    return vat;
  };

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values([owner, editor, viewer].map((id) => (
      { id, name: "Person", email: `vat-${id}@example.com` }
    )));
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": currentWorkspace }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: actor } })) as never);
  });

  after(async () => {
    mock.restoreAll();
    for (const id of [owner, editor, viewer]) await db.delete(users).where(eq(users.id, id));
  });

  describe("the setting", () => {
    it("is only for a business kept in pounds", async () => {
      for (const workspace of [{ type: "personal" as const }, { currency: "USD" }]) {
        const id = await books({ vat: false, ...workspace });
        const refused = await settings(id, { startDate: START, openingBalance: 0 });
        assert.equal(refused.status, 400);
        assert.match(refused.body.error, /only for business workspaces kept in pounds/);
      }
      const id = await books();
      for (const change of [{ type: "personal" }, { currency: "USD" }]) {
        const refused = await answer(await putWorkspace(request("PUT", change), params(id)));
        assert.equal(refused.status, 409);
      }
      assert.equal((await answer(await putWorkspace(request("PUT", { name: "Renamed" }), params(id)))).status, 200);
    });

    it("keeps the workspace in pounds, with or without money records", async () => {
      const id = await books();
      const relabel = async (currency: string) => answer(await putCurrency(request("PUT", { currency }), params(id)));
      const change = async () => answer(await putWorkspace(request("PUT", { currency: "USD" }), params(id)));
      for (const amount of [null, 12]) {
        if (amount) await ledger.create(id, { ...paid, amount, vatAmount: 2 });
        for (const refused of [await relabel("USD"), await change()]) {
          assert.equal(refused.status, 409);
          assert.match(refused.body.error, /VAT is turned on here, so this workspace has to stay in pounds/);
        }
      }
      const account = await accounts.create(id, {
        name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: START,
      });
      await db.update(financialAccounts).set({ currency: "USD" }).where(eq(financialAccounts.id, account.id));
      assert.equal((await relabel("GBP")).status, 200, "accounts left behind can still be put right");
      assert.equal((await accounts.getById(id, account.id)).currency, "GBP");

      const off = await books({ vat: false });
      assert.equal((await answer(await putCurrency(request("PUT", { currency: "USD" }), params(off)))).status, 200);
      assert.equal((await settings(off, { startDate: START, openingBalance: 0 })).status, 400);
    });

    it("keeps a start date and an opening amount in either direction", async () => {
      const id = await books({ vat: false });
      assert.deepEqual(await settings(id, { startDate: "2026-11-01", openingBalance: 1240 }), {
        status: 200,
        body: { vat_start_date: "2026-11-01", vat_opening_balance: 1240, vat_basis: null, vat_quarter_ends: null },
      });
      assert.equal((await position(id)).owed, 1240);
      assert.equal((await settings(id, { startDate: START, openingBalance: -55.5 })).status, 200);
      assert.equal((await position(id)).owed, -55.5);
      assert.equal((await settings(id, { startDate: "2026-02-30", openingBalance: 0 })).status, 400);
      assert.equal((await settings(id, { startDate: START, openingBalance: 0.001 })).status, 400);
      assert.equal((await settings(id, {})).status, 400, "a missing date must not turn VAT off");
      assert.equal((await position(id)).owed, -55.5);
    });

    it("can be turned off until a payment has VAT recorded", async () => {
      const id = await books({ opening: 10 });
      await ledger.create(id, { ...paid, amount: 5, vatAmount: 0 });
      assert.equal((await position(id)).canTurnOff, true);
      assert.deepEqual((await settings(id, { startDate: null })).body, {
        vat_start_date: null, vat_opening_balance: 0, vat_basis: null, vat_quarter_ends: null,
      });
      assert.equal(await getVatPosition(id), null);

      await settings(id, { startDate: START, openingBalance: 0 });
      const before = await ledger.create(id, { ...paid, date: "2026-01-05", amount: 120, vatAmount: 20 });
      assert.equal((await position(id)).canTurnOff, false);
      const refused = await settings(id, { startDate: null });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /cannot be turned off once a payment has VAT recorded/);
      await ledger.update(id, before.id, { vatAmount: 0 });
      assert.equal((await settings(id, { startDate: null })).status, 200);
    });

    it("is changed by the owner alone, and seen by everyone", async () => {
      const id = await books({ opening: 1240 });
      for (const member of [editor, viewer]) {
        await as(member, async () => {
          assert.equal((await settings(id, { startDate: null })).status, 404);
          const { body } = await answer(await readVat());
          assert.equal(body.vat.owed, 1240);
          const listed = (await answer(await listWorkspaces())).body.workspaces;
          assert.equal(listed.find((row: { id: string }) => row.id === id).vat_start_date, START);
        });
      }
    });
  });

  describe("on a payment", () => {
    it("keeps no VAT and not checked apart", async () => {
      const id = await books();
      const unchecked = await post({ ...paid, amount: 58.8, payee: "Design software" });
      const none = await post({ ...paid, amount: 34, vatAmount: 0 });
      assert.equal(unchecked.body.transaction.vat_amount, null);
      assert.equal(none.body.transaction.vat_amount, 0);
      const vat = await position(id);
      assert.equal(vat.uncheckedCount, 1);
      assert.deepEqual(vat.unchecked.map((row) => row.payee), ["Design software"]);

      assert.equal((await patch(unchecked.body.id, { vatAmount: 0 })).body.transaction.vat_amount, 0);
      assert.equal((await position(id)).uncheckedCount, 0);
      assert.equal((await patch(unchecked.body.id, { vatAmount: null })).body.transaction.vat_amount, null);
      assert.equal((await position(id)).uncheckedCount, 1);
    });

    it("is refused with a reason when it does not fit", async () => {
      const id = await books();
      const { id: client } = await clients.create(id, { name: "Client" });
      const dollars = { originalCurrency: "USD", originalAmount: 100, feeAmount: 2 };
      const cases: [object, RegExp][] = [
        [{ amount: 10, vatAmount: 10.01 }, /cannot be more than the payment/],
        [{ amount: 10, vatAmount: -1 }, /cannot be below zero/],
        [{ amount: 10, vatAmount: 1.005 }, /at most 2 decimal places/],
        [{ amount: 82, ...dollars, vatAmount: 80.01 }, /without its fee/],
        [{ amount: 10, type: "giving", category: "Tithe", vatAmount: 1 }, /Giving has no VAT/],
        [{ amount: 10, type: "giving", category: "Tithe", vatSettlement: true }, /Giving has no VAT/],
        [{ amount: 10, vatSettlement: true, vatAmount: 4 }, /all VAT/],
        [{ amount: 10, vatSettlement: true, clientId: client }, /cannot belong to a client/],
        [{ amount: 82, ...dollars, vatSettlement: true }, /always in pounds/],
      ];
      for (const [body, reason] of cases) {
        const refused = await post({ ...paid, ...body });
        assert.equal(refused.status, 400, JSON.stringify(body));
        assert.match(refused.body.error, reason);
      }
      assert.equal((await post({ ...paid, amount: 82, ...dollars, vatAmount: 80 })).status, 201);
    });

    it("cannot be entered while VAT is off", async () => {
      await books({ vat: false });
      for (const body of [{ vatAmount: 0 }, { vatAmount: 2 }, { vatSettlement: true }]) {
        const refused = await post({ ...paid, amount: 12, ...body });
        assert.equal(refused.status, 400);
        assert.match(refused.body.error, /Turn on VAT in Settings/);
      }
      const plain = await post({ ...paid, amount: 12 });
      assert.equal(plain.status, 201);
      assert.equal((await patch(plain.body.id, { vatAmount: 2 })).status, 400);
      assert.equal((await patch(plain.body.id, { amount: 13 })).status, 200);
    });

    it("stays when the payment changes, unless it no longer fits", async () => {
      const id = await books();
      const { body } = await post({ ...paid, amount: 120, vatAmount: 20 });
      assert.equal((await patch(body.id, { notes: "Paid late" })).body.transaction.vat_amount, 20);
      const refused = await patch(body.id, { amount: 19.99 });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /includes £20\.00 of VAT/);
      assert.equal((await patch(body.id, { amount: 19.99, vatAmount: 3.33 })).status, 200);
      const gift = await patch(body.id, { type: "giving", category: "Offering" });
      assert.equal(gift.body.transaction.vat_amount, null);
      assert.equal((await position(id)).uncheckedCount, 0, "a gift has nothing to check");
    });

    it("can be checked after the payment is reconciled", async () => {
      const id = await books();
      const { body } = await post({ ...paid, amount: 120 });
      await db.update(transactions).set({ status: "reconciled" }).where(eq(transactions.id, body.id));
      assert.equal((await patch(body.id, { vatAmount: 20, vatSettlement: false })).status, 200);
      assert.equal((await position(id)).reclaimed, 20);
      assert.equal((await patch(body.id, { vatSettlement: true })).body.transaction.vat_amount, 120);
    });

    it("is found by amount when an HMRC payment is already in the ledger", async () => {
      await books();
      const find = async (query: string) => answer(await findHmrc(
        new NextRequest(`http://localhost/api/vat/possible-hmrc-payment?${query}`),
      ));
      const older = await post({ ...paid, amount: 1240, date: "2026-10-07" });
      const nearer = await post({ ...paid, amount: 1240, date: "2026-11-05" });
      for (let day = 1; day <= 28; day++) {
        const date = `2026-12-${String(day).padStart(2, "0")}`;
        await post({ ...paid, amount: 5, date });
        await post({ ...paid, amount: 6, date });
      }
      const query = "type=expense&amount=1240&date=2026-11-07";
      assert.equal((await find(query)).body.payment.id, nearer.body.id);
      await patch(nearer.body.id, { vatSettlement: true });
      assert.equal((await find(query)).body.payment.id, older.body.id, "one already marked is not offered");
      assert.equal((await find("type=income&amount=1240&date=2026-11-07")).body.payment, null);
      assert.equal((await find("type=giving&amount=1240&date=2026-11-07")).status, 400);
    });

    it("is seen by viewers and changed only by editors", async () => {
      await books();
      const { body } = await as(editor, () => post({ ...paid, amount: 120, vatAmount: 20 }));
      await as(viewer, async () => {
        const list = await answer(await listTransactions(new NextRequest("http://localhost/api/transactions")));
        assert.equal(list.body.transactions[0].vat_amount, 20);
        assert.equal((await patch(body.id, { vatAmount: 0 })).status, 401);
        assert.equal((await post({ ...paid, amount: 50, vatSettlement: true })).status, 401);
      });
    });

    it("is protected by the database as well", async () => {
      const id = await books();
      const { id: client } = await clients.create(id, { name: "Client" });
      const row = await ledger.create(id, { ...paid, amount: 120, vatAmount: 20 });
      const refuses = (change: ReturnType<typeof sql>) => assert.rejects(
        db.execute(sql`update transactions set ${change} where id = ${row.id}`),
        (error: Error & { cause?: { constraint?: string } }) => /^chk_transactions_vat_/.test(error.cause?.constraint ?? ""),
      );
      await refuses(sql`vat_amount = 120.01`);
      await refuses(sql`vat_amount = -0.01`);
      await refuses(sql`amount = 19.99`);
      await refuses(sql`type = 'giving'`);
      await refuses(sql`vat_settlement = true`);
      await refuses(sql`vat_settlement = true, vat_amount = null`);
      await refuses(sql`vat_settlement = true, vat_amount = amount, client_id = ${client}`);
    });
  });

  describe("what is owed", () => {
    it("matches the worked example, so far and at the end", async () => {
      const id = await books();
      const usd = (originalAmount: number, feeAmount?: number) => ({ originalCurrency: "USD", originalAmount, feeAmount });
      const enter = (rows: object[]) => Promise.all(rows.map(async (row) => {
        const saved = await post({ ...paid, ...row });
        assert.equal(saved.status, 201, JSON.stringify(saved.body));
      }));
      await enter([
        { ...received, amount: 5760, vatAmount: 960, payee: "Client deposit" },
        { amount: 280, vatAmount: 0, payee: "Samples" },
        { amount: 56, vatAmount: 56, payee: "Import VAT on samples" },
        { amount: 720, vatAmount: 120, payee: "Kwame, plus VAT" },
        { amount: 1730, ...usd(2062.5, 11.25), vatAmount: 0, payee: "China supplier deposit" },
        { amount: 34, vatAmount: 0, payee: "Labels" },
        { amount: 200, vatAmount: 0, payee: "Ama, part of her fee" },
      ]);
      const now = await position(id);
      assert.deepEqual([now.collected, now.reclaimed, now.owed, now.uncheckedCount], [960, 176, 784, 0]);

      await enter([
        { ...received, amount: 8640, vatAmount: 1440, payee: "Client balance" },
        { amount: 420, vatAmount: 70, payee: "Safety testing" },
        { amount: 3850, ...usd(4812.5), vatAmount: 0, payee: "China supplier balance" },
        { amount: 700, vatAmount: 0, payee: "Air freight, zero-rated" },
        { amount: 1504, vatAmount: 1284, payee: "Duty and import VAT" },
        { amount: 673.6, vatAmount: 0, payee: "Ama, the rest" },
        { amount: 186.8, vatAmount: 0, payee: "Esi" },
      ]);
      const end = await position(id);
      assert.deepEqual([end.collected, end.reclaimed, end.owed], [2400, 1530, 870]);
      const report = await getAnalytics(id, "custom", quarter);
      assert.deepEqual([report.totalIncome, report.totalExpenses], [12000, 8824.4], "reports leave VAT out");
      assert.equal(Number(report.netBalance.toFixed(2)), 3175.6);
    });

    it("takes back VAT on refunds in both directions", async () => {
      const id = await books();
      await ledger.create(id, { ...received, amount: 1200, vatAmount: 200 });
      await ledger.create(id, { ...paid, amount: 420, vatAmount: 70 });
      assert.equal((await position(id)).owed, 130);
      await ledger.create(id, { ...received, category: "Refunds", amount: 420, vatAmount: 70 });
      assert.equal((await position(id)).owed, 200, "a supplier's refund ends the reclaim");
      await ledger.create(id, { ...paid, category: "Refunds", amount: 600, vatAmount: 100 });
      assert.equal((await position(id)).owed, 100, "half refunded to the client");
      await ledger.create(id, { ...paid, category: "Refunds", amount: 600, vatAmount: 100 });
      assert.equal((await position(id)).owed, 0);
    });

    it("clears with payments to HMRC and refunds from HMRC", async () => {
      const id = await books({ opening: 1240 });
      const { body } = await post({ ...paid, amount: 1240, payee: "HMRC", vatSettlement: true });
      assert.deepEqual([body.transaction.vat_amount, body.transaction.vat_settlement], [1240, true]);
      const vat = await position(id);
      assert.deepEqual([vat.reclaimed, vat.paidToHmrc, vat.owed], [0, 1240, 0]);

      assert.equal((await patch(body.id, { amount: 1000 })).body.transaction.vat_amount, 1000, "it stays all VAT");
      assert.equal((await position(id)).owed, 240);
      assert.equal((await patch(body.id, { vatAmount: 5 })).status, 400);
      assert.equal((await patch(body.id, { vatSettlement: false })).body.transaction.vat_amount, null);
      await ledger.remove(id, body.id);

      await updateVatSettings(owner, id, { startDate: START, openingBalance: -300 });
      await ledger.create(id, { ...received, amount: 300, vatSettlement: true });
      const refunded = await position(id);
      assert.deepEqual([refunded.collected, refunded.receivedFromHmrc, refunded.owed], [0, 300, 0]);
    });

    it("counts from the start date and nothing before it", async () => {
      const id = await books();
      await ledger.create(id, { ...received, date: "2026-09-30", amount: 120, vatAmount: 20 });
      await ledger.create(id, { ...received, date: "2026-09-30", amount: 50 });
      await ledger.create(id, { ...received, date: START, amount: 240, vatAmount: 40 });
      await ledger.create(id, { ...received, date: START, amount: 60 });
      const vat = await position(id);
      assert.deepEqual([vat.owed, vat.uncheckedCount], [40, 1]);
      await updateVatSettings(owner, id, { startDate: "2026-07-01" });
      const earlier = await position(id);
      assert.deepEqual([earlier.owed, earlier.uncheckedCount], [60, 2]);
    });
  });

  describe("everywhere else", () => {
    it("comes out of reports and reserves, and leaves the balance", async () => {
      const id = await books();
      const bank = await accounts.create(id, {
        name: "Bank", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 100, openingDate: START,
      });
      await applyChristianStewardshipPreset(id, START);
      const sale = await ledger.create(id, { ...received, accountId: bank.id, amount: 5760 });
      const cost = await ledger.create(id, { ...paid, accountId: bank.id, amount: 420 });
      const figures = async () => {
        const { totalIncome, totalExpenses } = await getAnalytics(id, "custom", quarter);
        return {
          report: [totalIncome, totalExpenses],
          balance: (await accounts.getById(id, bank.id)).currentBalance,
          reserves: (await getReserveSummary(id)).map(({ reservedMinor }) => reservedMinor),
        };
      };
      assert.deepEqual(await figures(), { report: [5760, 420], balance: 5440, reserves: [57_600, 28_800] });
      await ledger.update(id, sale.id, { vatAmount: 960 });
      await ledger.update(id, cost.id, { vatAmount: 70 });
      assert.deepEqual(await figures(), { report: [4800, 350], balance: 5440, reserves: [48_000, 24_000] });
    });

    it("adds VAT to the export and the statement", async () => {
      const id = await books({ opening: 1240 });
      await ledger.create(id, { ...paid, amount: 420, vatAmount: 70 });
      await ledger.create(id, { ...paid, date: "2026-11-11", amount: 34, vatAmount: 0 });
      await ledger.create(id, { ...paid, date: "2026-11-12", amount: 58.8 });
      await ledger.create(id, { ...paid, date: "2026-11-13", amount: 1240, vatSettlement: true });
      const exported = await createWorkspaceExport(id);
      assert.deepEqual([exported.workspace.vatStartDate, exported.workspace.vatOpeningBalance], [START, "1240.00"]);
      assert.deepEqual(
        (exported.data.transactions as ledger.CreateInput[]).map((row) => [row.vatAmount, row.vatSettlement])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        [["0.00", false], ["1240.00", true], ["70.00", false], [null, false]],
      );

      const statement = await getTransactionStatement(id, quarter);
      const csv = statementCsv(statement).trimEnd().split("\r\n");
      assert.ok(csv[0].endsWith(",exchange_rate,vat_amount,vat_settlement"));
      assert.deepEqual(csv.slice(1).map((row) => row.split(",").slice(-2).join()), [
        '"70.00","false"', '"0.00","false"', '"","false"', '"1240.00","true"',
      ]);
      const html = statementHtml(statement, quarter);
      for (const cell of ["70.00 GBP", "0.00 GBP", "Not checked", "HMRC payment"]) {
        assert.ok(html.includes(`<td class="amount">${cell}</td>`), cell);
      }
    });

    it("leaves workspaces without VAT as they were", async () => {
      const id = await books({ vat: false });
      await ledger.create(id, { ...paid, amount: 420 });
      const statement = await getTransactionStatement(id, quarter);
      assert.equal("showVat" in statement, false);
      assert.doesNotMatch(statementCsv(statement), /vat/i);
      assert.doesNotMatch(statementHtml(statement, quarter), /VAT/);
      assert.deepEqual((await answer(await readVat())).body, { vat: null });
    });
  });
});
