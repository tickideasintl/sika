import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq, getTableColumns, getTableName, is } from "drizzle-orm";
import { PgBigInt53, PgNumeric, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import * as accounts from "./financial-accounts";
import { getAnalytics } from "./analytics";
import * as budgets from "./budgets";
import { lockWorkspaceLedger } from "./ledger-lock";
import * as onboarding from "./onboarding";
import * as stewardship from "./stewardship-allocations";
import * as transactions from "./transactions";
import {
  correctCurrencyLabel,
  getCurrencyStatus,
  getImportCurrency,
  MONEY_TABLES,
  WorkspaceCurrencyError,
} from "./workspace-currency";
import * as workspaces from "./workspaces";

const june = { startDate: "2026-06-01", endDate: "2026-06-30" };

async function withWorkspace(
  run: (ids: { userId: string; workspaceId: string }) => Promise<void>,
  currency = "GBP",
) {
  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Currency test", email: `${userId}@example.com` });
  try {
    await db.insert(schema.workspaces).values({ id: workspaceId, userId, name: "Books", type: "business", currency });
    await run({ userId, workspaceId });
  } finally {
    await db.delete(schema.users).where(eq(schema.users.id, userId));
  }
}

const currencyOf = async (userId: string, workspaceId: string) =>
  (await workspaces.getById(userId, workspaceId))?.currency;

const addAccount = (workspaceId: string, currency: string, name = "Bank") => accounts.create(workspaceId, {
  name, accountClass: "asset", accountType: "checking", currency, openingBalance: 1000, openingDate: "2026-05-01",
});

const expense = { amount: 400, date: "2026-06-03", type: "expense", category: "Supplies" } as const;

it("locks on every table that holds an amount in the workspace currency", () => {
  const holdsMoney = (Object.values(schema) as unknown[]).filter((table): table is PgTable => is(table, PgTable)).filter((table) => {
    const columns = getTableColumns(table) as Record<string, unknown>;
    return "workspaceId" in columns
      && Object.values(columns).some((column) => is(column, PgNumeric) || is(column, PgBigInt53));
  });
  assert.deepEqual(MONEY_TABLES.map(getTableName).sort(), holdsMoney.map(getTableName).sort());
});

describe("workspace currency", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  it("can be chosen freely while the workspace is empty", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      assert.equal((await workspaces.update(userId, workspaceId, { currency: "USD" })).currency, "USD");
      assert.deepEqual(await getCurrencyStatus(userId, workspaceId), {
        currency: "USD", locked: false, mismatched: [], usedInPayments: [],
      });
    });
  });

  it("cannot be changed once there is a transaction, an account or a budget", async () => {
    const records: Record<string, (workspaceId: string) => Promise<unknown>> = {
      transaction: (id) => transactions.create(id, expense),
      account: (id) => addAccount(id, "GBP"),
      budget: (id) => budgets.create(id, { category: "Supplies", amount: 500, period: "monthly", type: "expense", ...june }),
    };
    for (const [name, record] of Object.entries(records)) {
      await withWorkspace(async ({ userId, workspaceId }) => {
        await record(workspaceId);
        await assert.rejects(workspaces.update(userId, workspaceId, { currency: "USD" }), /its currency is fixed/, name);
        assert.equal(await currencyOf(userId, workspaceId), "GBP", name);
        assert.equal((await getCurrencyStatus(userId, workspaceId)).locked, true, name);
      });
    }
  });

  it("keeps other settings editable, including saves that repeat the same currency", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      await transactions.create(workspaceId, expense);
      const row = await workspaces.update(userId, workspaceId, { name: "Shop", currency: "GBP", envelopeBudgetingEnabled: true });
      assert.deepEqual([row.name, row.currency, row.envelopeBudgetingEnabled], ["Shop", "GBP", true]);
    });
  });

  it("waits for a record being saved at the same moment, then refuses", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      let change!: Promise<unknown>;
      await db.transaction(async (tx) => {
        await tx.insert(schema.budgets).values({
          id: crypto.randomUUID(), userId, workspaceId, category: "Supplies", amount: "500", period: "monthly", type: "expense", ...june,
        });
        change = workspaces.update(userId, workspaceId, { currency: "USD" }).then(() => "changed", (error: Error) => error);
        assert.equal(await Promise.race([change, new Promise((resolve) => setTimeout(resolve, 200, "waiting"))]), "waiting");
      });
      assert.ok(await change instanceof WorkspaceCurrencyError);
      assert.equal(await currencyOf(userId, workspaceId), "GBP");
    });
  });

  it("lets first-run setup choose the currency and add the first records", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      await onboarding.complete(userId, workspaceId, {
        currency: "NGN",
        budget: { category: "Food", amount: 500, period: "monthly", type: "expense", ...june },
        transaction: { ...expense },
      });
      assert.equal(await currencyOf(userId, workspaceId), "NGN");
      assert.equal((await onboarding.getStatus(userId, workspaceId))?.hasCompleted, true);
    });
  });

  it("finishes setup late in the same currency, but cannot change it from there", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      await transactions.create(workspaceId, expense);
      await assert.rejects(onboarding.complete(userId, workspaceId, { currency: "USD" }), /its currency is fixed/);
      assert.equal(await onboarding.getStatus(userId, workspaceId), null);
      await onboarding.complete(userId, workspaceId, { currency: "GBP" });
      assert.equal(await currencyOf(userId, workspaceId), "GBP");
    });
  });

  it("accepts only supported currencies, and leaves a workspace that has another alone", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      for (const currency of ["ZZZ", "KWD", "JPY", "gbp"]) {
        await assert.rejects(workspaces.update(userId, workspaceId, { currency }), currency);
        await assert.rejects(workspaces.create(userId, { name: currency, type: "personal", currency }), currency);
        await assert.rejects(correctCurrencyLabel(userId, workspaceId, { currency }), currency);
      }
      for (const { code } of SUPPORTED_CURRENCIES) {
        assert.equal((await workspaces.update(userId, workspaceId, { currency: code })).currency, code);
      }
    });
    await withWorkspace(async ({ userId, workspaceId }) => {
      await onboarding.complete(userId, workspaceId, { currency: "KWD" });
      await addAccount(workspaceId, "KWD");
      const row = await workspaces.update(userId, workspaceId, { name: "Renamed", currency: "KWD" });
      assert.deepEqual([row.name, row.currency], ["Renamed", "KWD"]);
    }, "KWD");
  });

  it("corrects the workspace, accounts and giving reserves together without converting anything", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      const account = await addAccount(workspaceId, "GBP");
      await stewardship.applyChristianStewardshipPreset(workspaceId, june.startDate);
      await transactions.create(workspaceId, { amount: 1000, date: "2026-06-02", type: "income", category: "Sales", accountId: account.id });
      await transactions.create(workspaceId, { ...expense, accountId: account.id });
      const read = async () => {
        const { totalIncome, totalExpenses, safeToSpendBreakdown } = await getAnalytics(workspaceId, "custom", june);
        const { currentBalance } = await accounts.getById(workspaceId, account.id);
        return { totalIncome, totalExpenses, safeToSpendBreakdown, currentBalance };
      };
      const before = await read();

      assert.equal((await correctCurrencyLabel(userId, workspaceId, { currency: "USD" })).currency, "USD");

      assert.deepEqual(await read(), before);
      assert.equal(before.safeToSpendBreakdown.remaining, 450);
      assert.equal((await accounts.getById(workspaceId, account.id)).currency, "USD");
      const reserves = await stewardship.getReserveSummary(workspaceId);
      assert.deepEqual([...new Set(reserves.map((reserve) => reserve.currency))], ["USD"]);
      await stewardship.recordReserveFulfillment(workspaceId, userId, {
        bucketId: reserves[0].bucket.id, amountMinor: 1000, date: "2026-06-05",
      });
    });
  });

  it("refuses to correct to a currency that payments were already sent or received in", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      const account = await addAccount(workspaceId, "GBP");
      const payment = await transactions.create(workspaceId, {
        ...expense, amount: 394.21, accountId: account.id, originalCurrency: "USD", originalAmount: 500,
      });

      await assert.rejects(
        correctCurrencyLabel(userId, workspaceId, { currency: "USD" }),
        (error: Error) => error instanceof WorkspaceCurrencyError && /already sent or received in USD/.test(error.message),
      );
      assert.equal(await currencyOf(userId, workspaceId), "GBP");
      assert.equal((await accounts.getById(workspaceId, account.id)).currency, "GBP");
      assert.deepEqual((await getCurrencyStatus(userId, workspaceId)).usedInPayments, ["USD"]);

      await correctCurrencyLabel(userId, workspaceId, { currency: "EUR" });
      await transactions.update(workspaceId, payment.id, { originalCurrency: null, originalAmount: null });
      assert.equal((await correctCurrencyLabel(userId, workspaceId, { currency: "USD" })).currency, "USD");
    });
  });

  it("realigns a workspace whose currency was changed before the lock existed", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      const pounds = await addAccount(workspaceId, "GBP", "Old");
      await db.update(schema.workspaces).set({ currency: "USD" }).where(eq(schema.workspaces.id, workspaceId));
      const dollars = await addAccount(workspaceId, "USD", "New");
      const transfer = { fromAccountId: pounds.id, toAccountId: dollars.id, amount: 500, date: "2026-06-06" };

      assert.deepEqual((await getCurrencyStatus(userId, workspaceId)).mismatched, ["GBP"]);
      await assert.rejects(accounts.createTransfer(workspaceId, transfer), /labelled GBP and USD/);
      await assert.rejects(getImportCurrency(workspaceId, pounds.id), /Old is labelled GBP but this workspace is in USD/);

      await correctCurrencyLabel(userId, workspaceId, { currency: "USD" });

      assert.deepEqual((await getCurrencyStatus(userId, workspaceId)).mismatched, []);
      assert.equal(await getImportCurrency(workspaceId, pounds.id), "USD");
      await accounts.createTransfer(workspaceId, transfer);
    });
  });

  it("only lets the owner correct or inspect it", async () => {
    await withWorkspace(async ({ workspaceId }) => {
      await withWorkspace(async ({ userId: editorId }) => {
        await db.insert(schema.workspaceMemberships).values({ workspaceId, userId: editorId, role: "editor" });
        await assert.rejects(correctCurrencyLabel(editorId, workspaceId, { currency: "USD" }), /unauthorized/);
        await assert.rejects(getCurrencyStatus(editorId, workspaceId), /unauthorized/);
        await assert.rejects(workspaces.update(editorId, workspaceId, { currency: "USD" }), /unauthorized/);
      });
    });
  });

  it("refuses an import reviewed in a currency the workspace no longer has", async () => {
    await withWorkspace(async ({ workspaceId }) => {
      assert.equal(await getImportCurrency(workspaceId, null, "GBP"), "GBP");
      await assert.rejects(getImportCurrency(workspaceId, null, "USD"), /now in GBP. Reload/);
    });
  });

  it("does not save rows read in the old currency when a correction lands first", async () => {
    await withWorkspace(async ({ userId, workspaceId }) => {
      const account = await addAccount(workspaceId, "GBP");
      const rows = [{
        lineNumber: 1, ...expense, payee: "Supplier", notes: null, tags: [], externalId: "bank-1",
      }];
      let saving!: Promise<unknown>;
      await db.transaction(async (tx) => {
        await lockWorkspaceLedger(tx, workspaceId);
        saving = transactions.importRows(workspaceId, account.id, rows, "GBP").then(() => "saved", (error: Error) => error);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await tx.update(schema.workspaces).set({ currency: "USD" }).where(eq(schema.workspaces.id, workspaceId));
        await tx.update(schema.financialAccounts).set({ currency: "USD" }).where(eq(schema.financialAccounts.id, account.id));
      });
      assert.ok(await saving instanceof WorkspaceCurrencyError);
      await transactions.importRows(workspaceId, account.id, rows, await currencyOf(userId, workspaceId));
      assert.equal((await accounts.getById(workspaceId, account.id)).currentBalance, 600);
    });
  });
});
