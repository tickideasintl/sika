import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { financialAccounts, transactions, users, workspaces } from "@/db/schema";
import { statementHtml } from "@/lib/transaction-statement";
import { getTransactionStatement } from "./transaction-statement";
import { correctCurrencyLabel } from "./workspace-currency";

describe("transaction statement query", { skip: !process.env.DATABASE_URL }, () => {
  it("includes both bounds, ignores other workspaces, and keeps empty periods", async () => {
    const userId = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const otherWorkspace = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    const otherAccount = crypto.randomUUID();
    const startId = crypto.randomUUID();
    const endId = crypto.randomUUID();

    await db.insert(users).values({ id: userId, name: "Statement test", email: `${userId}@example.com` });
    try {
      await db.insert(workspaces).values([
        { id: workspaceId, userId, name: "Home", type: "personal", currency: "EUR" },
        { id: otherWorkspace, userId, name: "Work", type: "business", currency: "USD" },
      ]);
      const account = { userId, accountClass: "asset", accountType: "checking", openingDate: "2024-01-01" } as const;
      await db.insert(financialAccounts).values([
        { ...account, id: accountId, workspaceId, name: "Current", currency: "EUR" },
        { ...account, id: otherAccount, workspaceId: otherWorkspace, name: "Private account", currency: "USD" },
      ]);
      const base = { userId, workspaceId, amount: "4.00", category: "Food", type: "expense" } as const;
      await db.insert(transactions).values([
        { ...base, id: startId, date: "2024-02-01", accountId, status: "pending" },
        { ...base, id: endId, date: "2024-02-29", accountId: otherAccount, status: "reconciled" },
        { ...base, id: crypto.randomUUID(), date: "2024-02-15", workspaceId: otherWorkspace },
        { ...base, id: crypto.randomUUID(), date: "2024-01-31" },
        { ...base, id: crypto.randomUUID(), date: "2024-03-01" },
      ]);

      await correctCurrencyLabel(userId, workspaceId, { currency: "GBP" });
      const range = {
        startDate: "2024-02-01", endDate: "2024-02-29",
      };
      const statement = await getTransactionStatement(workspaceId, range);
      assert.equal(statement.workspaceName, "Home");
      assert.deepEqual(
        statement.transactions.map(({ id, accountId, accountName, status, currency }) => (
          { id, accountId, accountName, status, currency }
        )),
        [
          { id: startId, accountId, accountName: "Current", status: "pending", currency: "GBP" },
          { id: endId, accountId: null, accountName: null, status: "reconciled", currency: "GBP" },
        ],
      );
      const html = statementHtml(statement, range);
      assert.match(html, /GBP<\/th><td class="amount">0\.00<\/td><td class="amount">8\.00<\/td>/);
      assert.doesNotMatch(html, /EUR/);
      assert.deepEqual(await getTransactionStatement(workspaceId, {
        startDate: "2024-04-01", endDate: "2024-04-30",
      }), { workspaceName: "Home", currency: "GBP", transactions: [] });
    } finally {
      await db.delete(users).where(eq(users.id, userId));
    }
  });
});
