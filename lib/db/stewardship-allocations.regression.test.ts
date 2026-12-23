import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { budgets, goals, incomeAllocations, users, workspaces } from "@/db/schema";
import { createRecurringMoneyOccurrences, fixedClock } from "@/lib/recurring-money-occurrences";
import { getAnalytics } from "./analytics";
import * as recurring from "./recurring-outgoings";
import {
  applyChristianStewardshipPreset, createPlanVersion, getAllocationOverview,
  getReserveSummary, recordReserveFulfillment,
} from "./stewardship-allocations";
import * as ledger from "./transactions";
import { createWorkspaceExport } from "./workspace-export";

const january = { startDate: "2026-01-01", endDate: "2026-01-31" };
const salary = { type: "income", amount: 1000, category: "Salary", date: "2026-01-10" } as const;

async function fixture(run: (workspaceId: string, userId: string, otherWorkspaceId: string) => Promise<void>) {
  const [userId, workspaceId, otherWorkspaceId] = Array.from({ length: 3 }, () => crypto.randomUUID());
  await db.insert(users).values({ id: userId, name: "Allocation tester", email: `${userId}@example.com` });
  try {
    await db.insert(workspaces).values([
      { id: workspaceId, userId, name: "Personal", type: "personal", currency: "GBP", isDefault: true },
      { id: otherWorkspaceId, userId, name: "Other", type: "personal", currency: "GBP", isDefault: false },
    ]);
    await run(workspaceId, userId, otherWorkspaceId);
  } finally {
    await db.delete(users).where(eq(users.id, userId));
  }
}

function journal(workspaceId: string, id: string) {
  return db.select().from(incomeAllocations).where(and(
    eq(incomeAllocations.workspaceId, workspaceId), eq(incomeAllocations.sourceTransactionId, id),
  ));
}

describe("stewardship allocation regression", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  it("opts in prospectively and allocates only eligible cleared income, including deduplicated imports", async () => {
    await fixture(async (workspaceId, _userId, otherWorkspaceId) => {
      const old = await ledger.create(workspaceId, salary);
      assert.deepEqual(await getReserveSummary(workspaceId), []);
      const plan = await applyChristianStewardshipPreset(workspaceId, "2026-01-01");
      assert.equal(plan.buckets.length, 6);
      assert.deepEqual(await journal(workspaceId, old.id), []);
      const preEffective = await ledger.create(workspaceId, { ...salary, date: "2025-12-31" });
      const refund = await ledger.create(workspaceId, { ...salary, category: "Refunds" });
      const other = await ledger.create(otherWorkspaceId, salary);
      for (const row of [preEffective, refund, other]) assert.deepEqual(await journal(row.workspaceId, row.id), []);

      const pending = await ledger.create(workspaceId, { ...salary, status: "pending" });
      assert.deepEqual(await journal(workspaceId, pending.id), []);
      const preview = await getAllocationOverview(workspaceId, january.endDate);
      assert.equal(preview.pending.find((row) => row.id === pending.id)?.preview.buckets[0].amountMinor, 10_000);
      await ledger.update(workspaceId, pending.id, { status: "cleared" });
      assert.equal((await journal(workspaceId, pending.id)).length, 6);

      const row = {
        ...salary, amount: 20, lineNumber: 2, externalId: "imported-income", notes: null, tags: [],
        payee: "Employer",
      };
      const imported = await ledger.importRows(workspaceId, null, [row]);
      assert.equal(imported.importedIds.length, 1);
      assert.equal((await journal(workspaceId, imported.importedIds[0])).length, 6);
      const duplicate = await ledger.importRows(workspaceId, null, [row]);
      assert.deepEqual(duplicate.importedIds, []);
      assert.deepEqual(duplicate.duplicateLineNumbers, [2]);
      assert.equal((await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe)?.reservedMinor, 10_200);
      assert.deepEqual(await getReserveSummary(otherWorkspaceId), []);
      const exported = await createWorkspaceExport(workspaceId);
      assert.equal(exported.data.allocationPlanVersions.length, 1);
      assert.equal(exported.data.allocationBuckets.length, 6);
      assert.equal(exported.data.incomeAllocations.length, 12);
    });
  });

  it("applies later versions and income changes as deltas without rewriting recorded gifts", async () => {
    await fixture(async (workspaceId, userId) => {
      const plan = await applyChristianStewardshipPreset(workspaceId, "2026-01-01");
      const source = await ledger.create(workspaceId, salary);
      const { transactionId } = await recordReserveFulfillment(workspaceId, userId, {
        bucketId: plan.buckets[0].id, date: "2026-01-11", amountMinor: 3000,
      });
      const version = await createPlanVersion(workspaceId, {
        name: "Explicit gross", incomeBasis: "gross", effectiveDate: "2026-01-15", eligibleCategories: ["Salary"],
        buckets: [{ key: "tithe", name: "Tithe", basisPoints: 1200, isTithe: true }],
      });
      assert.equal((await journal(workspaceId, source.id)).filter((entry) => entry.planVersionId === version.id).length, 0);
      await ledger.update(workspaceId, source.id, { date: "2026-01-16", grossIncomeAmount: 1500, amount: 900 });
      const updated = (await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe);
      assert.deepEqual([updated?.reservedMinor, updated?.fulfilledMinor, updated?.remainingReserveMinor], [18_000, 3000, 15_000]);
      assert.equal((await ledger.getById(workspaceId, transactionId))?.amount, "30.00");
      const entries = await journal(workspaceId, source.id);
      assert(entries.some((entry) => entry.entryType === "adjustment" && entry.amountMinor === -10_000));
      assert(entries.some((entry) => entry.entryType === "adjustment" && entry.amountMinor === 18_000));
      const noGross = await ledger.create(workspaceId, { ...salary, date: "2026-01-17" });
      assert.deepEqual(await journal(workspaceId, noGross.id), []);
      assert.equal((await getAllocationOverview(workspaceId, january.endDate)).missingGross[0]?.id, noGross.id);

      await createPlanVersion(workspaceId, {
        name: "Revised", effectiveDate: "2026-01-15",
        buckets: [{ key: "tithe", name: "Tithe", basisPoints: 600, isTithe: true }],
      });
      const revised = (await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe);
      assert.deepEqual([revised?.reservedMinor, revised?.fulfilledMinor], [11_400, 3000]);
      await ledger.bulkUpdateMetadata(workspaceId, { ids: [source.id], category: "Refunds" });
      assert.equal((await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe)?.reservedMinor, 6000);
      await ledger.remove(workspaceId, noGross.id);
      assert.equal((await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe)?.remainingReserveMinor, 0);
      assert.equal((await ledger.getById(workspaceId, transactionId))?.amount, "30.00");
    });
  });

  it("charges a gift only once, supports linking existing gifts, and excludes linked goal and budget reserves", async () => {
    await fixture(async (workspaceId, userId, otherWorkspaceId) => {
      const goalId = crypto.randomUUID();
      const budgetId = crypto.randomUUID();
      await db.insert(goals).values({ id: goalId, userId, workspaceId, name: "Goal", targetAmount: "150" });
      await db.insert(budgets).values({
        id: budgetId, userId, workspaceId, category: "Giving", amount: "50",
        type: "giving", startDate: january.startDate, endDate: january.endDate,
      });
      const plan = await createPlanVersion(workspaceId, {
        name: "Custom", effectiveDate: january.startDate,
        buckets: [
          { key: "tithe", name: "Tithe", basisPoints: 1000, isTithe: true },
          { key: "fund", name: "Fund", basisPoints: 1500, isGivingReserve: true, linkedGoalId: goalId },
          { key: "offering", name: "Offering", basisPoints: 500, isGivingReserve: true, linkedBudgetId: budgetId },
        ],
      });
      const tithe = plan.buckets.find((bucket) => bucket.isTithe)!;
      await assert.rejects(createPlanVersion(otherWorkspaceId, {
        name: "Cross workspace", effectiveDate: january.startDate,
        buckets: [{ key: "foreign", name: "Foreign", basisPoints: 1000, linkedGoalId: goalId }],
      }), /Goal not found/);
      await ledger.create(workspaceId, salary);
      const analytics = () => getAnalytics(workspaceId, "custom", january);
      const before = await analytics();
      assert.equal(before.totalGivings, 0);
      assert.equal(before.safeToSpendBreakdown.stewardshipReserves, 100);
      assert.equal(before.safeToSpendBreakdown.remaining, 750);
      await assert.rejects(recordReserveFulfillment(otherWorkspaceId, userId, {
        bucketId: tithe.id, date: "2026-01-11", amountMinor: 100,
      }), /reserve not found/);
      await assert.rejects(recordReserveFulfillment(workspaceId, userId, {
        bucketId: tithe.id, date: "2026-01-11", amountMinor: 10_001,
      }), /exceeds the reserve/);
      await recordReserveFulfillment(workspaceId, userId, {
        bucketId: tithe.id, date: "2026-01-11", amountMinor: 5000,
      });
      const after = await analytics();
      assert.equal(after.totalGivings, 50);
      assert.equal(after.safeToSpendBreakdown.stewardshipReserves, 50);
      assert.equal(after.safeToSpendBreakdown.remaining, 750);
      const existing = await ledger.create(workspaceId, {
        type: "giving", category: "Tithe", amount: 20, date: "2026-01-12",
      });
      await recordReserveFulfillment(workspaceId, userId, { bucketId: tithe.id, transactionId: existing.id });
      await assert.rejects(recordReserveFulfillment(workspaceId, userId, {
        bucketId: tithe.id, transactionId: existing.id,
      }), /enough unlinked funds/);
      assert.equal((await analytics()).totalGivings, 70);
      assert.equal((await analytics()).safeToSpendBreakdown.stewardshipReserves, 30);
      await ledger.update(workspaceId, existing.id, { status: "pending" });
      assert.equal((await analytics()).safeToSpendBreakdown.stewardshipReserves, 50);
      assert.equal((await analytics()).safeToSpendBreakdown.remaining, 750);
      await ledger.remove(workspaceId, existing.id);
      assert.equal((await analytics()).safeToSpendBreakdown.stewardshipReserves, 50);
    });
  });

  it("preserves an existing reserve fulfillment when a cleared gift increases", async () => {
    await fixture(async (workspaceId, userId) => {
      const plan = await createPlanVersion(workspaceId, {
        name: "Tithe reserve", effectiveDate: january.startDate,
        buckets: [{ key: "tithe", name: "Tithe", basisPoints: 1000, isTithe: true }],
      });
      const income = await ledger.create(workspaceId, salary);
      const { transactionId } = await recordReserveFulfillment(workspaceId, userId, {
        bucketId: plan.buckets[0].id, date: "2026-01-11", amountMinor: 4000,
      });
      const fulfillments = async () => (await journal(workspaceId, income.id))
        .filter((entry) => entry.linkedGivingTransactionId === transactionId);
      const original = await fulfillments();
      assert.deepEqual(original.map((entry) => entry.amountMinor), [-4000]);

      await ledger.update(workspaceId, transactionId, { amount: 65 });

      assert.deepEqual(await fulfillments(), original);
      const [reserve] = await getReserveSummary(workspaceId);
      assert.equal(reserve.fulfilledMinor, 4000);
      assert.equal(reserve.remainingReserveMinor, 6000);
      const analytics = await getAnalytics(workspaceId, "custom", january);
      assert.equal(analytics.totalGivings, 65);
      assert.equal(analytics.safeToSpendBreakdown.stewardshipReserves, 60);
      assert.equal(analytics.safeToSpendBreakdown.remaining, 875);
    });
  });

  it("funds recurring income only when settled and reverses it on unmatch", async () => {
    await fixture(async (workspaceId) => {
      const occurrences = createRecurringMoneyOccurrences(fixedClock("2026-01-15T12:00:00Z"));
      await applyChristianStewardshipPreset(workspaceId, january.startDate);
      await recurring.create(workspaceId, {
        name: "Recurring pay", amount: 1200, type: "income", category: "Salary",
        dayOfMonth: 15, frequency: "monthly", startDate: january.startDate,
      });
      const [{ id: occurrenceId }] = (await occurrences.month(workspaceId, january.startDate)).occurrences;
      assert.deepEqual(await getReserveSummary(workspaceId), []);
      const result = await occurrences.settle(workspaceId, { action: "mark-paid", occurrenceId });
      assert.equal((await getReserveSummary(workspaceId)).find((item) => item.bucket.isTithe)?.reservedMinor, 12_000);
      await occurrences.settle(workspaceId, { action: "unmatch", occurrenceId, transactionId: result.transactionId });
      assert.deepEqual(await getReserveSummary(workspaceId), []);
      assert((await journal(workspaceId, result.transactionId)).some((entry) => entry.entryType === "adjustment"));
    });
  });
});
