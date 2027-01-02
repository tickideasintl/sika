import assert from "node:assert/strict";
import { it } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices, transactions, users, workspaceMemberships } from "@/db/schema";
import { statementFilename, statementRange } from "@/lib/transaction-statement";
import { getAnalytics } from "./analytics";
import { getTransactionStatement } from "./transaction-statement";
import * as workspaces from "./workspaces";

it("only the owner can set a workspace's reporting year, and only payments count", async () => {
  const userId = crypto.randomUUID();
  const viewer = crypto.randomUUID();
  await db.insert(users).values([userId, viewer].map((id) => ({
    id, name: "Year test", email: `${id}@example.test`,
  })));
  try {
    const home = await workspaces.getOrCreateDefault(userId);
    const studio = await workspaces.create(userId, { name: "Studio", type: "business" });
    assert.equal(home.yearEndMonth, 12);
    assert.equal(studio.yearEndMonth, 12);
    const workspaceId = studio.id;
    await db.insert(workspaceMemberships).values({ workspaceId, userId: viewer, role: "viewer" });
    await assert.rejects(workspaces.update(viewer, workspaceId, { yearEndMonth: 2 }), /unauthorized/);
    assert.equal(await workspaces.getYearEndMonth(workspaceId), 12);
    for (const yearEndMonth of [0, 2.5, 13]) {
      await assert.rejects(workspaces.update(userId, workspaceId, { yearEndMonth }), { name: "ZodError" });
    }

    const dates = ["2027-03-01", "2028-02-29", "2028-03-01", "2029-02-28", "2029-03-01"];
    await db.insert(transactions).values(dates.map((date) => ({
      id: crypto.randomUUID(), workspaceId, userId, date,
      amount: "10.00", type: "income" as const, category: "Design",
    })));
    const invoice = {
      id: crypto.randomUUID(), workspaceId, number: "AB1", direction: "sent" as const, party: "Example",
      issueDate: "2028-04-30", vatDate: "2028-04-30", amount: "500.00", vatAmount: "0.00",
    };
    await db.insert(invoices).values(invoice);
    await db.insert(invoices).values({
      ...invoice, id: crypto.randomUUID(), number: "CN1", creditsInvoiceId: invoice.id, amount: "100.00",
    });

    const payments = () => db.select().from(transactions)
      .where(eq(transactions.workspaceId, workspaceId)).orderBy(transactions.date);
    const before = await payments();
    await workspaces.update(userId, workspaceId, { yearEndMonth: 2 });
    assert.deepEqual(await payments(), before);
    assert.equal(await workspaces.getYearEndMonth(home.id), 12);
    assert.equal((await workspaces.list(viewer))[0].yearEndMonth, 2);

    const range = statementRange("year", "2028-03-01", await workspaces.getYearEndMonth(workspaceId))!;
    assert.equal(statementFilename("year", range, "csv"), "sika-statement-year-2028-03-01-2029-02-28.csv");
    const statement = await getTransactionStatement(workspaceId, range);
    assert.deepEqual(statement.transactions.map((row) => row.date), dates.slice(2, 4));
    for (const mode of ["previous-period", "previous-year"] as const) {
      const today = { endDate: "2029-03-01" };
      const last = await getAnalytics(workspaceId, "last-year", today, mode);
      assert.deepEqual(last.period, range);
      assert.deepEqual(last.previousPeriod, { startDate: "2027-03-01", endDate: "2028-02-29" });
      assert.equal(last.totalIncome, 20);
      assert.equal(last.totalExpenses, 0);
      assert.equal(last.comparisons.incomeChange, 0);
      const current = await getAnalytics(workspaceId, "this-year", today, mode);
      assert.deepEqual(current.period, { startDate: today.endDate, endDate: today.endDate });
      assert.equal(current.totalIncome, 10);
      assert.deepEqual(current.previousPeriod, { startDate: "2028-03-01", endDate: "2028-03-01" });
    }
  } finally {
    await db.delete(users).where(inArray(users.id, [userId, viewer]));
  }
});
