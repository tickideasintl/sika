import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { countsAs } from "@sika/core/refunds";
import { db } from "@/db/client";
import {
  allocationBuckets, allocationPlanVersions, budgets, goals, incomeAllocations,
  transactions, workspaces,
} from "@/db/schema";
import { localDateString } from "@/lib/civil-date";
import {
  allocationPlanInputSchema, calculateAllocations, CHRISTIAN_STEWARDSHIP_PRESET,
  fromMinorUnits, getIncomeBasisMinor, isEligibleIncome, reserveFulfillmentInputSchema, toMinorUnits,
} from "@/lib/stewardship-allocations";
import { assertDateIsOpen, assertInWorkspace } from "./financial-accounts";
import { assertDesignationInWorkspace, assertRecipientInWorkspace } from "./giving-recipients";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { countsAsType } from "./refunds";

type Plan = typeof allocationPlanVersions.$inferSelect;
type Bucket = typeof allocationBuckets.$inferSelect;
type Transaction = typeof transactions.$inferSelect;
type JournalEntry = typeof incomeAllocations.$inferInsert;
type AllocationWriter = Pick<LedgerTransaction, "select" | "insert">;
type PlanVersion = Plan & { buckets: Bucket[] };
type PlanInput = z.input<typeof allocationPlanInputSchema>;
type Income = Pick<
  Transaction,
  "amount" | "grossIncomeAmount" | "vatAmount" | "vatSettlement" | "category" | "date" | "status" | "type" | "tags"
> & Partial<Pick<Transaction, "isRefund">>;

export class StewardshipError extends Error {}

async function workspace(workspaceId: string, executor: LedgerReader) {
  const [row] = await executor.select({ currency: workspaces.currency, userId: workspaces.userId })
    .from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!row) throw new Error("Workspace not found");
  return row;
}

function applicablePlan(versions: PlanVersion[], date: string) {
  return versions.find((version) => version.isActive && version.effectiveDate <= date);
}

export async function listPlanVersions(workspaceId: string, executor: LedgerReader = db): Promise<PlanVersion[]> {
  const versions = await executor.select().from(allocationPlanVersions)
    .where(eq(allocationPlanVersions.workspaceId, workspaceId))
    .orderBy(desc(allocationPlanVersions.effectiveDate), desc(allocationPlanVersions.createdAt), desc(allocationPlanVersions.id));
  if (!versions.length) return [];
  const buckets = await executor.select().from(allocationBuckets)
    .where(eq(allocationBuckets.workspaceId, workspaceId))
    .orderBy(asc(allocationBuckets.sortOrder));
  const byPlan = Map.groupBy(buckets, (bucket) => bucket.planVersionId);
  return versions.map((version) => ({ ...version, buckets: byPlan.get(version.id) ?? [] }));
}

export async function createPlanVersion(workspaceId: string, input: PlanInput) {
  const { buckets, ...plan } = allocationPlanInputSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const owner = await workspace(workspaceId, tx);
    for (const bucket of buckets) {
      if (bucket.linkedBudgetId) {
        const [budget] = await tx.select({ id: budgets.id }).from(budgets)
          .where(and(eq(budgets.workspaceId, workspaceId), eq(budgets.id, bucket.linkedBudgetId)));
        if (!budget) throw new Error("Budget not found");
      }
      if (bucket.linkedGoalId) {
        const [goal] = await tx.select({ id: goals.id }).from(goals)
          .where(and(eq(goals.workspaceId, workspaceId), eq(goals.id, bucket.linkedGoalId)));
        if (!goal) throw new Error("Goal not found");
      }
      if (bucket.linkedGivingRecipientId) {
        await assertRecipientInWorkspace(workspaceId, bucket.linkedGivingRecipientId, tx);
        if (bucket.linkedGivingDesignationId) {
          await assertDesignationInWorkspace(workspaceId, bucket.linkedGivingDesignationId, bucket.linkedGivingRecipientId, tx);
        }
      }
    }
    const [previous] = await tx.select({ createdAt: allocationPlanVersions.createdAt })
      .from(allocationPlanVersions)
      .where(and(eq(allocationPlanVersions.workspaceId, workspaceId), eq(allocationPlanVersions.isActive, true)))
      .orderBy(asc(allocationPlanVersions.createdAt)).limit(1);
    const [version] = await tx.insert(allocationPlanVersions)
      .values({ ...plan, id: crypto.randomUUID(), workspaceId, userId: owner.userId }).returning();
    const createdBuckets = await tx.insert(allocationBuckets).values(buckets.map((bucket, sortOrder) => ({
      ...bucket, id: crypto.randomUUID(), planVersionId: version.id, workspaceId, sortOrder,
      isGivingReserve: bucket.isTithe || bucket.isGivingReserve,
    }))).returning();

    // Opt-in never retroactively reserves existing income. Later backdated versions
    // adjust income recorded since opt-in, without altering its recorded gifts.
    if (previous && version.isActive) {
      const affected = await tx.selectDistinct({ transaction: transactions }).from(transactions)
        .leftJoin(incomeAllocations, and(
          eq(incomeAllocations.workspaceId, transactions.workspaceId),
          eq(incomeAllocations.sourceTransactionId, transactions.id),
        )).where(and(
          eq(transactions.workspaceId, workspaceId),
          eq(countsAsType, "income"),
          gte(transactions.date, version.effectiveDate),
          or(gte(transactions.createdAt, previous.createdAt), sql`${incomeAllocations.id} is not null`),
        ));
      const versions = await listPlanVersions(workspaceId, tx);
      for (const { transaction } of affected) {
        if (applicablePlan(versions, transaction.date)?.id === version.id) {
          await syncIncomeAllocation(tx, transaction, "adjustment", "Plan version changed", versions);
        }
      }
    }
    return { ...version, buckets: createdBuckets };
  });
}

export function applyChristianStewardshipPreset(workspaceId: string, effectiveDate: string) {
  return createPlanVersion(workspaceId, {
    ...CHRISTIAN_STEWARDSHIP_PRESET, buckets: [...CHRISTIAN_STEWARDSHIP_PRESET.buckets], effectiveDate,
  });
}

function calculated(income: Income, version: PlanVersion, preview = false) {
  if (!isEligibleIncome(income, version, preview)) return null;
  const incomeMinor = getIncomeBasisMinor(income, version);
  if (incomeMinor === null) return { incomeMinor, unallocatedMinor: null, buckets: [] };
  const allocation = calculateAllocations(Math.abs(incomeMinor), version.buckets, version.roundingBucketKey);
  // Money paid back to a client takes out what the same income would have put in.
  const sign = incomeMinor < 0 ? -1 : 1;
  return {
    incomeMinor,
    unallocatedMinor: sign * allocation.unallocatedMinor,
    buckets: allocation.amounts.map((amount, i) => ({ ...version.buckets[i], amountMinor: sign * amount.amountMinor })),
  };
}

export function previewIncomeAllocations(income: Income, versions: PlanVersion[]) {
  const plan = applicablePlan(versions, income.date);
  return plan ? calculated(income, plan, true) : null;
}

/**
 * Whether a plan already covers this income: it has entries, or was recorded after opt-in.
 * Checking the VAT on earlier income must not start setting money aside from it.
 */
export async function isIncomeSinceOptIn(tx: AllocationWriter, income: Transaction) {
  const [entry] = await tx.select({ id: incomeAllocations.id }).from(incomeAllocations).where(and(
    eq(incomeAllocations.workspaceId, income.workspaceId),
    eq(incomeAllocations.sourceTransactionId, income.id),
  )).limit(1);
  if (entry) return true;
  const [first] = await tx.select({ createdAt: allocationPlanVersions.createdAt }).from(allocationPlanVersions)
    .where(and(eq(allocationPlanVersions.workspaceId, income.workspaceId), eq(allocationPlanVersions.isActive, true)))
    .orderBy(asc(allocationPlanVersions.createdAt)).limit(1);
  return first !== undefined && income.createdAt >= first.createdAt;
}

export async function syncIncomeAllocation(
  tx: AllocationWriter,
  income: Transaction,
  entryType: "allocation" | "adjustment",
  note?: string,
  versions?: PlanVersion[],
) {
  if (entryType === "allocation" && (countsAs(income) !== "income" || income.status !== "cleared")) return;
  const workspaceId = income.workspaceId;
  const plan = countsAs(income) === "income"
    ? applicablePlan(versions ?? await listPlanVersions(workspaceId, tx), income.date)
    : undefined;
  const target = plan ? calculated(income, plan) : null;
  const previous: JournalEntry[] = entryType === "adjustment"
    ? await tx.select().from(incomeAllocations).where(and(
      eq(incomeAllocations.workspaceId, workspaceId),
      eq(incomeAllocations.sourceTransactionId, income.id),
      ne(incomeAllocations.entryType, "fulfillment"),
    ))
    : [];
  if (!target?.buckets.length && !previous.length) return;
  const currency = previous[0]?.currency ?? (await workspace(workspaceId, tx)).currency;
  const deltas = new Map<string, JournalEntry>();
  function add(entry: JournalEntry, amount: number) {
    const key = JSON.stringify([entry.bucketId, entry.effectiveDate, entry.currency]);
    const old = deltas.get(key);
    deltas.set(key, {
      ...entry,
      id: crypto.randomUUID(), amountMinor: (old?.amountMinor ?? 0) + amount,
      entryType, note, createdAt: undefined,
    });
  }
  for (const entry of previous) add(entry, -entry.amountMinor);
  for (const bucket of target?.buckets ?? []) {
    add({
      id: "", workspaceId, sourceTransactionId: income.id, planVersionId: bucket.planVersionId,
      bucketId: bucket.id, entryType, amountMinor: 0, currency,
      basisPointsApplied: bucket.basisPoints, effectiveDate: income.date,
    }, bucket.amountMinor);
  }
  const entries = [...deltas.values()].filter((entry) => entry.amountMinor !== 0);
  if (entries.length) await tx.insert(incomeAllocations).values(entries);
}

export async function reverseGiftFulfillments(tx: AllocationWriter, gift: Transaction) {
  const outstanding = await tx.select({
    sourceTransactionId: incomeAllocations.sourceTransactionId,
    planVersionId: incomeAllocations.planVersionId,
    bucketId: incomeAllocations.bucketId,
    currency: incomeAllocations.currency,
    basisPointsApplied: incomeAllocations.basisPointsApplied,
    amountMinor: sql<number>`-sum(${incomeAllocations.amountMinor})`.mapWith(Number),
  }).from(incomeAllocations).where(and(
    eq(incomeAllocations.workspaceId, gift.workspaceId),
    eq(incomeAllocations.entryType, "fulfillment"),
    eq(incomeAllocations.linkedGivingTransactionId, gift.id),
  )).groupBy(
    incomeAllocations.sourceTransactionId, incomeAllocations.planVersionId, incomeAllocations.bucketId,
    incomeAllocations.currency, incomeAllocations.basisPointsApplied,
  ).having(sql`sum(${incomeAllocations.amountMinor}) < 0`);
  if (!outstanding.length) return;
  await tx.insert(incomeAllocations).values(outstanding.map((entry): JournalEntry => ({
    ...entry, id: crypto.randomUUID(), workspaceId: gift.workspaceId, entryType: "fulfillment",
    linkedGivingTransactionId: gift.id, effectiveDate: gift.date, note: "Gift changed or removed; reserve restored",
  })));
}

/** Undo what a transaction set aside or fulfilled, before it is removed. */
export async function releaseReserves(tx: AllocationWriter, transaction: Transaction) {
  if (countsAs(transaction) === "income") {
    await syncIncomeAllocation(tx, { ...transaction, status: "pending" }, "adjustment", "Income removed");
  } else if (transaction.type === "giving") {
    await reverseGiftFulfillments(tx, transaction);
  }
}

function givingBucket(bucket: Bucket) {
  return bucket.isGivingReserve || bucket.isTithe;
}

function reserveKey(bucket: Bucket, currency: string) {
  return JSON.stringify([bucket.key, currency, bucket.linkedBudgetId, bucket.linkedGoalId,
    bucket.linkedGivingRecipientId, bucket.linkedGivingDesignationId]);
}

async function readReserveGroups(workspaceId: string, executor: LedgerReader, asOf?: string) {
  const rows = await executor.select({
    bucket: allocationBuckets,
    versionDate: allocationPlanVersions.effectiveDate,
    versionCreated: allocationPlanVersions.createdAt,
    sourceTransactionId: incomeAllocations.sourceTransactionId,
    currency: incomeAllocations.currency,
    reservedMinor: sql<number>`coalesce(sum(${incomeAllocations.amountMinor}) filter (where ${incomeAllocations.entryType} <> 'fulfillment'), 0)`.mapWith(Number),
    fulfilledMinor: sql<number>`-coalesce(sum(${incomeAllocations.amountMinor}) filter (where ${incomeAllocations.entryType} = 'fulfillment'), 0)`.mapWith(Number),
  }).from(incomeAllocations)
    .innerJoin(allocationBuckets, and(
      eq(incomeAllocations.bucketId, allocationBuckets.id),
      eq(incomeAllocations.workspaceId, allocationBuckets.workspaceId),
    )).innerJoin(allocationPlanVersions, eq(allocationBuckets.planVersionId, allocationPlanVersions.id))
    .where(and(eq(incomeAllocations.workspaceId, workspaceId), asOf ? lte(incomeAllocations.effectiveDate, asOf) : undefined))
    .groupBy(allocationBuckets.id, allocationPlanVersions.id, incomeAllocations.sourceTransactionId, incomeAllocations.currency)
    .orderBy(desc(allocationPlanVersions.effectiveDate), desc(allocationPlanVersions.createdAt), asc(allocationBuckets.sortOrder));
  return [...Map.groupBy(rows, (row) => reserveKey(row.bucket, row.currency)).values()]
    .filter((group) => group.some((row) => givingBucket(row.bucket)))
    .map((group) => {
      const givingRows = group.filter((row) => givingBucket(row.bucket));
      const { bucket, currency } = givingRows[0];
      const reservedMinor = givingRows.reduce((sum, row) => sum + row.reservedMinor, 0);
      const fulfilledMinor = givingRows.reduce((sum, row) => sum + row.fulfilledMinor, 0);
      return {
        bucket, currency, reservedMinor, fulfilledMinor,
        remainingReserveMinor: Math.max(0, reservedMinor - fulfilledMinor),
        sources: givingRows,
      };
    }).filter((group) => group.reservedMinor > 0 || group.fulfilledMinor > 0);
}

export async function getReserveSummary(workspaceId: string, asOf?: string) {
  const groups = await readReserveGroups(workspaceId, db, asOf);
  return groups.map(({ bucket, currency, reservedMinor, fulfilledMinor, remainingReserveMinor }) => ({
    bucket, currency, reservedMinor, fulfilledMinor, remainingReserveMinor,
  }));
}

export async function getSafeToSpendReserves(workspaceId: string, endDate: string) {
  const [reserves, owner] = await Promise.all([
    getReserveSummary(workspaceId, endDate),
    workspace(workspaceId, db),
  ]);
  return fromMinorUnits(reserves.reduce((sum, item) => {
    return item.currency === owner.currency && !item.bucket.linkedBudgetId && !item.bucket.linkedGoalId
      ? sum + item.remainingReserveMinor
      : sum;
  }, 0));
}

export async function recordReserveFulfillment(
  workspaceId: string,
  userId: string,
  raw: z.input<typeof reserveFulfillmentInputSchema>,
) {
  const input = reserveFulfillmentInputSchema.parse(raw);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    const owner = await workspace(workspaceId, tx);
    const [selected] = await tx.select().from(allocationBuckets).where(and(
      eq(allocationBuckets.workspaceId, workspaceId), eq(allocationBuckets.id, input.bucketId),
    ));
    if (!selected || !givingBucket(selected)) throw new Error("Giving reserve not found");
    const [existing] = input.transactionId ? await tx.select().from(transactions).where(and(
      eq(transactions.workspaceId, workspaceId), eq(transactions.id, input.transactionId),
    )) : [];
    if (input.transactionId && !existing) throw new Error("Gift not found");
    if (existing && (existing.type !== "giving" || existing.status === "pending")) {
      throw new StewardshipError("Select a cleared or reconciled giving transaction");
    }
    if (existing && selected.linkedGivingRecipientId && (
      existing.givingRecipientId !== selected.linkedGivingRecipientId ||
      (selected.linkedGivingDesignationId && existing.givingDesignationId !== selected.linkedGivingDesignationId)
    )) throw new StewardshipError("The gift does not match the reserve’s recipient or fund");
    const date = existing?.date ?? input.date!;
    const key = reserveKey(selected, owner.currency);
    const groups = await readReserveGroups(workspaceId, tx, date);
    const reserve = groups.find((group) => reserveKey(group.bucket, group.currency) === key);
    const current = (await readReserveGroups(workspaceId, tx)).find((group) =>
      reserveKey(group.bucket, group.currency) === key,
    );
    const [linked] = existing ? await tx.select({
      amountMinor: sql<number>`-coalesce(sum(${incomeAllocations.amountMinor}), 0)`.mapWith(Number),
    }).from(incomeAllocations).where(and(
      eq(incomeAllocations.workspaceId, workspaceId),
      eq(incomeAllocations.linkedGivingTransactionId, existing.id),
      eq(incomeAllocations.entryType, "fulfillment"),
    )) : [];
    const giftAvailable = existing ? toMinorUnits(existing.amount) - (linked?.amountMinor ?? 0) : null;
    const amountMinor = input.amountMinor ?? giftAvailable ?? 0;
    if (amountMinor <= 0 || (giftAvailable !== null && amountMinor > giftAvailable)) {
      throw new StewardshipError("This gift does not have enough unlinked funds");
    }
    if (!reserve || amountMinor > Math.min(reserve.remainingReserveMinor, current?.remainingReserveMinor ?? 0)) {
      throw new StewardshipError("The gift exceeds the reserve available on that date");
    }
    const transactionId = existing?.id ?? crypto.randomUUID();
    if (!existing) {
      if (input.accountId) {
        const account = await assertInWorkspace(workspaceId, input.accountId, tx);
        assertDateIsOpen(account, date);
      }
      await tx.insert(transactions).values({
        id: transactionId, userId, workspaceId, type: "giving", status: "cleared", date,
        amount: String(fromMinorUnits(amountMinor)), category: selected.isTithe ? "Tithe" : "Giving",
        accountId: input.accountId, givingRecipientId: selected.linkedGivingRecipientId,
        givingDesignationId: selected.linkedGivingDesignationId, notes: input.note,
      });
    }
    let remaining = amountMinor;
    const entries: JournalEntry[] = [];
    for (const source of reserve.sources) {
      if (!remaining) break;
      const portion = Math.min(remaining, Math.max(0, source.reservedMinor - source.fulfilledMinor));
      if (!portion) continue;
      entries.push({
        id: crypto.randomUUID(), workspaceId, sourceTransactionId: source.sourceTransactionId,
        planVersionId: source.bucket.planVersionId, bucketId: source.bucket.id, entryType: "fulfillment",
        currency: source.currency, basisPointsApplied: source.bucket.basisPoints,
        amountMinor: -portion, linkedGivingTransactionId: transactionId, effectiveDate: date, note: input.note,
      });
      remaining -= portion;
    }
    await tx.insert(incomeAllocations).values(entries);
    return { transactionId };
  });
}

export async function getAllocationOverview(workspaceId: string, today = localDateString()) {
  const [versions, reserves, owner] = await Promise.all([
    listPlanVersions(workspaceId),
    getReserveSummary(workspaceId, today),
    workspace(workspaceId, db),
  ]);
  const activePlan = applicablePlan(versions, today) ?? null;
  const [sources, pending, withoutGross, gifts] = versions.length ? await Promise.all([
    db.select({
      id: incomeAllocations.sourceTransactionId,
    }).from(incomeAllocations)
      .where(and(eq(incomeAllocations.workspaceId, workspaceId), ne(incomeAllocations.entryType, "fulfillment")))
      .groupBy(incomeAllocations.sourceTransactionId)
      .orderBy(desc(sql`max(${incomeAllocations.createdAt})`)).limit(12),
    db.select().from(transactions).where(and(
      eq(transactions.workspaceId, workspaceId), eq(countsAsType, "income"), eq(transactions.status, "pending"),
    )).orderBy(desc(transactions.date)).limit(12),
    db.select().from(transactions).where(and(
      eq(transactions.workspaceId, workspaceId), eq(transactions.type, "income"), eq(transactions.isRefund, false),
      ne(transactions.status, "pending"), isNull(transactions.grossIncomeAmount),
    )).orderBy(desc(transactions.date)).limit(12),
    db.select({
      id: transactions.id, amount: transactions.amount, date: transactions.date, payee: transactions.payee,
      category: transactions.category, givingRecipientId: transactions.givingRecipientId,
      givingDesignationId: transactions.givingDesignationId,
    }).from(transactions).where(and(
      eq(transactions.workspaceId, workspaceId), eq(transactions.type, "giving"), ne(transactions.status, "pending"),
    )).orderBy(desc(transactions.date), desc(transactions.createdAt)).limit(50),
  ]) : [[], [], [], []] as const;
  const ids = sources.map(({ id }) => id);
  const journal = ids.length ? await db.select({
    entry: incomeAllocations, bucket: allocationBuckets.name,
  }).from(incomeAllocations).innerJoin(allocationBuckets, eq(incomeAllocations.bucketId, allocationBuckets.id))
    .where(and(eq(incomeAllocations.workspaceId, workspaceId), inArray(incomeAllocations.sourceTransactionId, ids),
      ne(incomeAllocations.entryType, "fulfillment")))
    .orderBy(desc(incomeAllocations.createdAt), asc(allocationBuckets.sortOrder)) : [];
  const sourceRows = ids.length ? await db.select().from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.id, ids))) : [];
  const bySource = Map.groupBy(journal, ({ entry }) => entry.sourceTransactionId);
  const recent = ids.map((id) => {
    const source = sourceRows.find((row) => row.id === id);
    const entries = bySource.get(id) ?? [];
    const latest = entries[0]?.entry;
    const plan = source && applicablePlan(versions, source.date);
    const projected = source && plan ? calculated(source, plan) : null;
    return {
      id, date: source?.date ?? latest?.effectiveDate, name: source?.payee || source?.category || "Removed income",
      depositMinor: source ? toMinorUnits(source.amount) : null,
      incomeMinor: projected?.incomeMinor ?? null,
      unallocatedMinor: projected?.unallocatedMinor ?? null,
      currency: latest?.currency ?? owner.currency,
      entries,
    };
  });
  return {
    activePlan, versions, reserves, recent, gifts, currency: owner.currency,
    missingGross: withoutGross.flatMap((row) => {
      const preview = previewIncomeAllocations(row, versions);
      return preview?.incomeMinor === null ? [{ id: row.id, date: row.date, name: row.payee || row.category }] : [];
    }),
    pending: pending.flatMap((row) => {
      const preview = previewIncomeAllocations(row, versions);
      return preview ? [{ id: row.id, date: row.date, name: row.payee || row.category, preview }] : [];
    }),
  };
}
