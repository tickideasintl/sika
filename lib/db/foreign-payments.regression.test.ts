import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as lastCurrency } from "@/app/api/transactions/last-original-currency/route";
import { GET as readTransaction, PATCH } from "@/app/api/transactions/[id]/route";
import { GET as listTransactions, POST } from "@/app/api/transactions/route";
import { db } from "@/db/client";
import { transactions, users, workspaces as workspaceTable } from "@/db/schema";
import { auth } from "@/lib/auth";
import { statementCsv, statementHtml } from "@/lib/transaction-statement";
import { getAnalytics } from "./analytics";
import * as accounts from "./financial-accounts";
import { getNetWorthSummary } from "./net-worth";
import { applyChristianStewardshipPreset, getReserveSummary } from "./stewardship-allocations";
import { getTransactionStatement } from "./transaction-statement";
import * as ledger from "./transactions";
import { createWorkspaceExport } from "./workspace-export";
import * as workspaces from "./workspaces";

const june = { startDate: "2026-06-01", endDate: "2026-06-30" };
const supplier = {
  amount: 396.46, date: "2026-06-10", type: "expense" as const, category: "Supplies", payee: "Shenzhen Supplier",
};
const dollars = { originalCurrency: "USD", originalAmount: 500 };

describe("payments in other currencies", { skip: !process.env.DATABASE_URL }, () => {
  const userId = crypto.randomUUID();
  let currentWorkspace: string;

  async function books(currency = "GBP") {
    const workspaceId = (await workspaces.create(userId, { name: `Books ${crypto.randomUUID()}`, type: "business", currency })).id;
    const account = (name: string, openingBalance: number) => accounts.create(workspaceId, {
      name, accountClass: "asset", accountType: "checking", currency, openingBalance, openingDate: "2026-05-01",
    });
    const bank = await account("Bank", 1000);
    const wise = await account("Wise pounds", 0);
    const read = async () => {
      const report = await getAnalytics(workspaceId, "custom", june);
      const balance = async (id: string) =>
        Number((await accounts.getById(workspaceId, id)).currentBalance.toFixed(2));
      return {
        income: report.totalIncome,
        expenses: report.totalExpenses,
        bank: await balance(bank.id),
        wise: await balance(wise.id),
        netWorth: Number((await getNetWorthSummary(workspaceId)).netWorth.toFixed(2)),
      };
    };
    currentWorkspace = workspaceId;
    return { workspaceId, bank: bank.id, wise: wise.id, read };
  }

  const send = async (method: "POST" | "PATCH", body: object, id = "") => {
    const request = new NextRequest(`http://localhost/api/transactions/${id}`, {
      method, body: JSON.stringify(body), headers: { "x-forwarded-for": crypto.randomUUID() },
    });
    const response = method === "POST"
      ? await POST(request)
      : await PATCH(request, { params: Promise.resolve({ id }) });
    return { status: response.status, body: await response.json() };
  };

  before(async () => {
    process.env.BETTER_AUTH_SECRET ||= "regression-secret-regression-secret-123";
    await db.insert(users).values({ id: userId, name: "Payer", email: `foreign-${userId}@example.com` });
    const nextHeaders = createRequire(import.meta.url)("next/headers");
    mock.method(nextHeaders, "headers", async () => new Headers({ "x-workspace-id": currentWorkspace }));
    mock.method(auth.api, "getSession", (async () => ({ user: { id: userId } })) as never);
  });

  after(async () => {
    mock.restoreAll();
    await db.delete(users).where(eq(users.id, userId));
  });

  it("costs a bank payment at the pounds that left", async () => {
    const { workspaceId, bank, read } = await books();
    const row = await ledger.create(workspaceId, { ...supplier, ...dollars, amount: 394.21, accountId: bank });
    assert.equal(ledger.foreignPaymentResponse(row).exchange_rate, 0.78842);
    assert.deepEqual(await read(), { income: 0, expenses: 394.21, bank: 605.79, wise: 0, netWorth: 605.79 });
  });

  it("counts an included fee once when Wise is paid straight from the bank", async () => {
    const { workspaceId, bank, read } = await books();
    const row = await ledger.create(workspaceId, { ...supplier, ...dollars, feeAmount: 2.14, accountId: bank });
    assert.equal(ledger.foreignPaymentResponse(row).exchange_rate, 0.78864);
    assert.deepEqual(await read(), { income: 0, expenses: 396.46, bank: 603.54, wise: 0, netWorth: 603.54 });
  });

  it("costs a payment from a topped-up Wise account once", async () => {
    const { workspaceId, bank, wise, read } = await books();
    await accounts.createTransfer(workspaceId, {
      fromAccountId: bank, toAccountId: wise, amount: 400, date: "2026-06-09",
    });
    assert.deepEqual(await read(), { income: 0, expenses: 0, bank: 600, wise: 400, netWorth: 1000 });
    await ledger.create(workspaceId, { ...supplier, ...dollars, feeAmount: 2.14, accountId: wise });
    assert.deepEqual(await read(), { income: 0, expenses: 396.46, bank: 600, wise: 3.54, netWorth: 603.54 });
  });

  it("keeps full and part refunds at the pounds that came back", async () => {
    const { workspaceId, bank, read } = await books();
    const paid = await ledger.create(workspaceId, { ...supplier, ...dollars, amount: 394.21, accountId: bank });
    const refund = { ...supplier, type: "income" as const, category: "Refunds", accountId: bank };
    const full = await ledger.create(workspaceId, { ...refund, ...dollars, amount: 371 });
    assert.equal(ledger.foreignPaymentResponse(full).exchange_rate, 0.742);
    assert.deepEqual(await read(), { income: 371, expenses: 394.21, bank: 976.79, wise: 0, netWorth: 976.79 });
    assert.deepEqual(await ledger.getById(workspaceId, paid.id), paid, "the payment itself is untouched");

    await ledger.remove(workspaceId, full.id);
    const part = await ledger.create(workspaceId, { ...refund, originalCurrency: "USD", originalAmount: 200, amount: 148.4 });
    assert.equal(ledger.foreignPaymentResponse(part).exchange_rate, 0.742);
    assert.equal((await read()).bank, 754.19);
  });

  it("tithes the home amount received", async () => {
    const { workspaceId } = await books();
    await applyChristianStewardshipPreset(workspaceId, june.startDate);
    await ledger.create(workspaceId, {
      amount: 1520, originalCurrency: "USD", originalAmount: 2000,
      date: "2026-06-10", type: "income", category: "Salary",
    });
    const tithe = (await getReserveSummary(workspaceId)).find(({ bucket }) => bucket.isTithe);
    assert.equal(tithe?.reservedMinor, 15_200);
  });

  it("returns the original amount from the API exactly as entered", async () => {
    await books();
    for (const [original_currency, original_amount] of [
      ["USD", 500], ["USD", 1234.5], ["JPY", 98765], ["KWD", 1.234], ["KWD", 123456789012.345], ["IDR", 999999999999.99],
    ] as const) {
      const created = await send("POST", { ...supplier, original_currency, original_amount, fee_amount: 2.14 });
      assert.equal(created.status, 201);
      const { id } = created.body;
      const read = await (await readTransaction(new NextRequest("http://localhost"), {
        params: Promise.resolve({ id }),
      })).json();
      const listed = await (await listTransactions(new NextRequest("http://localhost/api/transactions"))).json();
      for (const row of [created.body.transaction, read.transaction, listed.transactions[0]]) {
        assert.deepEqual(
          [row.amount, row.original_currency, row.original_amount, row.fee_amount],
          [396.46, original_currency, original_amount, 2.14],
        );
        assert.equal(typeof row.exchange_rate, "number");
      }
    }
    const { currency } = await (await lastCurrency()).json();
    assert.equal(currency, "IDR", "the last currency used is offered first");
  });

  it("offers no last currency in a workspace that has only used its own", async () => {
    await books();
    const created = await send("POST", supplier);
    assert.equal(created.status, 201);
    assert.deepEqual(
      [created.body.transaction.original_currency, created.body.transaction.original_amount,
        created.body.transaction.fee_amount, created.body.transaction.exchange_rate],
      [null, null, null, null],
    );
    assert.deepEqual(await (await lastCurrency()).json(), { currency: null });
  });

  it("refuses incomplete, home-currency and impossible payments with a reason", async () => {
    const { workspaceId } = await books();
    for (const [body, reason] of [
      [{ originalCurrency: "USD" }, /both the original currency/],
      [{ originalAmount: 500 }, /both the original currency/],
      [{ feeAmount: 2.14 }, /only be recorded with/],
      [{ originalCurrency: "GBP", originalAmount: 500 }, /already uses GBP/],
      [{ originalCurrency: "ZZZ", originalAmount: 500 }, /recognised currency/],
      [{ originalCurrency: "USD", originalAmount: 0 }, /above zero/],
      [{ originalCurrency: "USD", originalAmount: 1.234 }, /USD amounts can have at most 2/],
      [{ originalCurrency: "JPY", originalAmount: 1.5 }, /JPY amounts have no decimal/],
      [{ originalCurrency: "KWD", originalAmount: 1.2345 }, /KWD amounts can have at most 3/],
      [{ ...dollars, feeAmount: 0 }, /fee must be above zero/],
      [{ ...dollars, feeAmount: 396.46 }, /less than the full amount/],
      [{ ...dollars, feeAmount: 2.141 }, /at most 2 decimal/],
    ] as const) {
      const { status, body: { error } } = await send("POST", { ...supplier, ...body });
      assert.equal(status, 400, JSON.stringify(body));
      assert.match(error, reason);
    }
    assert.equal((await ledger.list(workspaceId)).length, 0);
  });

  it("checks an edit against what is already stored", async () => {
    await books();
    const { id } = (await send("POST", { ...supplier, ...dollars, feeAmount: 2.14, status: "pending" })).body;
    const edit = (body: object) => send("PATCH", body, id);

    assert.equal((await edit({ amount: 2 })).status, 400, "the stored fee would exceed the new total");
    assert.equal((await edit({ originalCurrency: null })).status, 400);
    assert.equal((await edit({ originalCurrency: "JPY", originalAmount: 500.5 })).status, 400);
    assert.equal((await edit({ originalCurrency: "GBP" })).status, 400);

    const real = await edit({ amount: 397.02, status: "cleared" });
    assert.deepEqual(
      [real.body.transaction.amount, real.body.transaction.original_amount, real.body.transaction.fee_amount],
      [397.02, 500, 2.14],
    );
    assert.equal((await edit({ notes: "Invoice 7" })).body.transaction.original_amount, 500);
    const plain = await edit({ originalCurrency: null, originalAmount: null, feeAmount: null });
    assert.deepEqual([plain.status, plain.body.transaction.original_currency, plain.body.transaction.amount], [200, null, 397.02]);
  });

  it("keeps a payment editable after its workspace changes to the same currency", async () => {
    const { workspaceId } = await books();
    const { id } = (await send("POST", { ...supplier, ...dollars, feeAmount: 2.14 })).body;
    await db.update(workspaceTable).set({ currency: "USD" }).where(eq(workspaceTable.id, workspaceId));
    const edited = await send("PATCH", { ...dollars, feeAmount: 2.14, amount: 396.46, notes: "Invoice 7" }, id);
    assert.deepEqual([edited.status, edited.body.transaction.notes], [200, "Invoice 7"]);
    assert.equal((await send("PATCH", { originalCurrency: "EUR" }, id)).status, 200);
    assert.equal((await send("PATCH", { ...dollars }, id)).status, 400, "choosing it afresh is still refused");
    assert.equal((await send("POST", { ...supplier, ...dollars })).status, 400);
  });

  it("enforces the pairing, sign and fee rules in the database", async () => {
    const { workspaceId } = await books();
    const insert = (values: string) => db.execute(sql`
      insert into transactions
        (id, user_id, workspace_id, amount, date, type, category, original_currency, original_amount, fee_amount)
      values (${crypto.randomUUID()}, ${userId}, ${workspaceId}, 396.46, '2026-06-10', 'expense', 'Supplies', ${sql.raw(values)})`);
    for (const valid of ["'USD', 500, 2.14", "'USD', 500, null", "null, null, null"]) await insert(valid);
    for (const [values, constraint] of [
      ["'USD', null, null", "chk_transactions_original_pair"],
      ["null, 500, null", "chk_transactions_original_pair"],
      ["'USD', 0, null", "chk_transactions_original_amount"],
      ["'USD', -5, null", "chk_transactions_original_amount"],
      ["null, null, 2.14", "chk_transactions_fee_amount"],
      ["'USD', 500, 0", "chk_transactions_fee_amount"],
      ["'USD', 500, 396.46", "chk_transactions_fee_amount"],
    ]) {
      await assert.rejects(insert(values), (error: { cause?: { constraint?: string } }) =>
        error.cause?.constraint === constraint, values);
    }
  });

  it("adds the payment to the statement and the workspace export", async () => {
    const { workspaceId, bank } = await books();
    await ledger.create(workspaceId, { ...supplier, amount: 10, date: "2026-06-01" });
    const plainHtml = statementHtml(await getTransactionStatement(workspaceId, june), june);
    assert.doesNotMatch(plainHtml, /Original amount/);

    await ledger.create(workspaceId, { ...supplier, ...dollars, feeAmount: 2.14, accountId: bank });
    await ledger.create(workspaceId, {
      ...supplier, date: "2026-06-11", amount: 5.2, originalCurrency: "JPY", originalAmount: 1000,
    });
    const statement = await getTransactionStatement(workspaceId, june);
    const lines = statementCsv(statement).trim().split("\r\n");
    assert.match(lines[0], /,notes,original_currency,original_amount,fee_amount,exchange_rate$/);
    assert.match(lines[1], /,"","","",""$/);
    assert.match(lines[2], /"-396\.46","GBP",.*,"USD","500\.00","2\.14","0\.78864"$/);
    assert.match(lines[3], /,"JPY","1000","","0\.0052"$/);

    const html = statementHtml(statement, june);
    assert.match(html, /500\.00 USD<\/td><td class="amount">2\.14 GBP<\/td><td class="amount">0\.78864/);
    assert.match(html, /GBP<\/th><td class="amount">0\.00<\/td><td class="amount">411\.66/);

    const exported = await createWorkspaceExport(workspaceId);
    assert.equal(exported.version, 10);
    const rows = exported.data.transactions as Record<string, unknown>[];
    const pick = (amount: string) => {
      const row = rows.find((candidate) => candidate.amount === amount)!;
      return [row.originalCurrency, row.originalAmount, row.feeAmount, row.exchangeRate];
    };
    assert.deepEqual(pick("396.46"), ["USD", "500.0000", "2.14", 0.78864]);
    assert.deepEqual(pick("10.00"), [null, null, null, null]);
  });

  it("leaves imported and existing rows without an original currency", async () => {
    const { workspaceId, bank } = await books();
    const { importedIds } = await ledger.importRows(workspaceId, bank, [{
      lineNumber: 2, amount: 394.21, date: "2026-06-10", type: "expense", category: "Supplies",
      payee: null, notes: "Supplier", tags: [], externalId: null,
    }]);
    const [row] = await db.select().from(transactions).where(eq(transactions.id, importedIds[0]));
    assert.deepEqual([row.originalCurrency, row.originalAmount, row.feeAmount], [null, null, null]);
  });
});
