import {
  accountInputSchema,
  allocationPlanInputSchema,
  calculateAccountBalanceMinor,
  calculateAllocations,
  calculateNetPositionMinor,
  CHRISTIAN_STEWARDSHIP_PRESET,
  isEligibleIncome,
  reserveFulfillmentInputSchema,
  workspaceInputSchema,
} from "@sika/core";
import { localDateKey } from "../date";
import { randomId } from "../random";
import type {
  AccountWithBalance,
  AllocationPlanInput,
  AllocationPlanWithBuckets,
  LocalFinanceRepository,
  LocalTransactionInput,
  ReserveFulfillmentInput,
} from "./repository";
import { localTransactionInputSchema, workspaceBackupSnapshotSchema } from "./snapshot-schema";
import type { SqliteExecutor } from "./sqlite-adapter";
import type {
  BucketReserveSummary,
  LocalAccount,
  LocalAllocationBucket,
  LocalAllocationPlan,
  LocalIncomeAllocation,
  LocalReserveFulfillment,
  LocalTransaction,
  LocalWorkspace,
  OverviewSummary,
  WorkspaceBackupSnapshot,
} from "./types";

type TransactionRow = Omit<LocalTransaction, "tags"> & { tags: string };
type PlanRow = Pick<LocalAllocationPlan, "id" | "workspaceId" | "createdAt" | "effectiveDate">
  & { isActive: 0 | 1; config: string };
type BucketRow = Pick<LocalAllocationBucket, "id" | "workspaceId" | "planId" | "key" | "sortOrder"> & { config: string };

const readTransaction = ({ tags, ...row }: TransactionRow): LocalTransaction => ({
  ...row, tags: JSON.parse(tags),
});

const readPlan = ({ isActive, config, ...row }: PlanRow): LocalAllocationPlan => ({
  ...JSON.parse(config), ...row, isActive: Boolean(isActive),
});

const readBucket = ({ config, ...row }: BucketRow): LocalAllocationBucket => ({
  ...JSON.parse(config), ...row,
});

const sumMinor = (amounts: number[]) => calculateNetPositionMinor(
  amounts.map((balanceMinor) => ({ accountClass: "asset", balanceMinor })),
);

async function requireWorkspace(tx: SqliteExecutor, workspaceId: string) {
  const workspace = await tx.getFirst<LocalWorkspace>("SELECT * FROM workspaces WHERE id = ?", workspaceId);
  if (!workspace) throw new Error("Workspace not found");
  return workspace;
}

async function requireAccount(tx: SqliteExecutor, workspaceId: string, accountId: string) {
  const account = await tx.getFirst<LocalAccount>(
    "SELECT * FROM accounts WHERE workspaceId = ? AND id = ?", workspaceId, accountId,
  );
  if (!account) throw new Error("Account not found in this workspace");
  return account;
}

async function requireTransaction(tx: SqliteExecutor, workspaceId: string, transactionId: string) {
  const row = await tx.getFirst<TransactionRow>(
    "SELECT * FROM transactions WHERE workspaceId = ? AND id = ?", workspaceId, transactionId,
  );
  if (!row) throw new Error("Transaction not found in this workspace");
  return readTransaction(row);
}

async function listAccounts(tx: SqliteExecutor, workspaceId: string, asOf: string): Promise<AccountWithBalance[]> {
  const rows = await tx.getAll<LocalAccount & { movementMinor: number }>(`
    SELECT a.*,
      COALESCE(SUM(CASE WHEN t.type = 'income' THEN t.amountMinor ELSE -t.amountMinor END), 0) AS movementMinor
    FROM accounts a
    LEFT JOIN transactions t ON t.workspaceId = a.workspaceId AND t.accountId = a.id
      AND t.status <> 'pending' AND t.date <= ?
    WHERE a.workspaceId = ?
    GROUP BY a.id ORDER BY a.name, a.id
  `, asOf, workspaceId);
  return rows.map(({ movementMinor, ...account }) => ({
    ...account,
    balanceMinor: calculateAccountBalanceMinor(account.openingBalanceMinor, account.accountClass, movementMinor),
  }));
}

async function listTransactions(tx: SqliteExecutor, workspaceId: string, limit = -1) {
  return (await tx.getAll<TransactionRow>(`
    SELECT * FROM transactions WHERE workspaceId = ?
    ORDER BY date DESC, createdAt DESC, rowid DESC LIMIT ?
  `, workspaceId, limit)).map(readTransaction);
}

async function getActivePlan(tx: SqliteExecutor, workspaceId: string, asOf: string) {
  const row = await tx.getFirst<PlanRow>(`
    SELECT * FROM allocation_plans WHERE workspaceId = ? AND isActive = 1 AND effectiveDate <= ?
    ORDER BY effectiveDate DESC, createdAt DESC, rowid DESC LIMIT 1
  `, workspaceId, asOf);
  if (!row) return null;
  const buckets = (await tx.getAll<BucketRow>(`
    SELECT * FROM allocation_buckets WHERE workspaceId = ? AND planId = ? ORDER BY sortOrder
  `, workspaceId, row.id)).map(readBucket);
  return { ...readPlan(row), buckets };
}

async function getBucketSummaries(tx: SqliteExecutor, workspaceId: string, asOf: string) {
  const rows = await tx.getAll<BucketRow & { reservedMinor: number; fulfilledMinor: number }>(`
    WITH reserved AS (
      SELECT a.bucketId, SUM(a.amountMinor) AS amount
      FROM income_allocations a JOIN transactions t ON t.id = a.transactionId
      WHERE a.workspaceId = ? AND t.date <= ? GROUP BY a.bucketId
    ), fulfilled AS (
      SELECT f.bucketId, SUM(f.amountMinor) AS amount
      FROM reserve_fulfillments f JOIN transactions t ON t.id = f.transactionId
      WHERE f.workspaceId = ? AND t.date <= ? GROUP BY f.bucketId
    )
    SELECT b.*, COALESCE(r.amount, 0) AS reservedMinor, COALESCE(f.amount, 0) AS fulfilledMinor
    FROM allocation_buckets b JOIN allocation_plans p ON p.id = b.planId
    LEFT JOIN reserved r ON r.bucketId = b.id LEFT JOIN fulfilled f ON f.bucketId = b.id
    WHERE b.workspaceId = ? AND p.isActive = 1 AND p.effectiveDate <= ?
    ORDER BY p.effectiveDate DESC, p.createdAt DESC, p.rowid DESC, b.sortOrder
  `, workspaceId, asOf, workspaceId, asOf, workspaceId, asOf);
  return rows.map(({ reservedMinor, fulfilledMinor, ...bucket }): BucketReserveSummary => ({
    bucket: readBucket(bucket),
    reservedMinor,
    fulfilledMinor,
    remainingReserveMinor: sumMinor([reservedMinor, -fulfilledMinor]),
  }));
}

async function insertAccount(tx: SqliteExecutor, row: LocalAccount) {
  await tx.run(`
    INSERT INTO accounts (id, workspaceId, name, accountClass, openingBalanceMinor, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `, row.id, row.workspaceId, row.name, row.accountClass, row.openingBalanceMinor, row.createdAt);
}

function transactionParams(row: LocalTransaction) {
  return [
    row.accountId, row.type, row.status, row.amountMinor, row.grossIncomeAmountMinor,
    row.date, row.category, row.notes, JSON.stringify(row.tags),
  ];
}

async function insertTransaction(tx: SqliteExecutor, row: LocalTransaction) {
  await tx.run(`
    INSERT INTO transactions (id, workspaceId, accountId, type, status, amountMinor,
      grossIncomeAmountMinor, date, category, notes, tags, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, row.id, row.workspaceId, ...transactionParams(row), row.createdAt);
}

async function insertPlan(tx: SqliteExecutor, { id, workspaceId, effectiveDate, isActive, createdAt, ...config }: LocalAllocationPlan) {
  await tx.run(`
    INSERT INTO allocation_plans (id, workspaceId, effectiveDate, isActive, config, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `, id, workspaceId, effectiveDate, Number(isActive), JSON.stringify(config), createdAt);
}

async function insertBucket(tx: SqliteExecutor, { id, workspaceId, planId, key, sortOrder, ...config }: LocalAllocationBucket) {
  await tx.run(`
    INSERT INTO allocation_buckets (id, workspaceId, planId, key, sortOrder, config)
    VALUES (?, ?, ?, ?, ?, ?)
  `, id, workspaceId, planId, key, sortOrder, JSON.stringify(config));
}

async function insertAllocation(tx: SqliteExecutor, row: LocalIncomeAllocation) {
  await tx.run(`
    INSERT INTO income_allocations (workspaceId, transactionId, bucketId, amountMinor) VALUES (?, ?, ?, ?)
  `, row.workspaceId, row.transactionId, row.bucketId, row.amountMinor);
}

async function insertFulfillment(tx: SqliteExecutor, row: LocalReserveFulfillment) {
  await tx.run(`
    INSERT INTO reserve_fulfillments (id, workspaceId, transactionId, bucketId, amountMinor, note)
    VALUES (?, ?, ?, ?, ?, ?)
  `, row.id, row.workspaceId, row.transactionId, row.bucketId, row.amountMinor, row.note);
}

async function allocateIncome(tx: SqliteExecutor, row: LocalTransaction) {
  if (row.type !== "income" || row.status === "pending") return [];
  const plan = await getActivePlan(tx, row.workspaceId, row.date);
  if (!plan || !isEligibleIncome({ ...row, amount: 0 }, plan)) return [];
  const basis = plan.incomeBasis === "gross" ? row.grossIncomeAmountMinor : row.amountMinor;
  if (basis === null) return [];
  const { amounts } = calculateAllocations(basis, plan.buckets, plan.roundingBucketKey);
  const bucketIds: string[] = [];
  for (const [index, { amountMinor }] of amounts.entries()) {
    if (amountMinor === 0) continue;
    const bucketId = plan.buckets[index].id;
    await insertAllocation(tx, { workspaceId: row.workspaceId, transactionId: row.id, bucketId, amountMinor });
    bucketIds.push(bucketId);
  }
  return bucketIds;
}

async function assertReserveCoverage(tx: SqliteExecutor, workspaceId: string, bucketIds: string[]) {
  for (const bucketId of new Set(bucketIds)) {
    const shortfall = await tx.getFirst(`
      WITH events AS (
        SELECT t.date, a.amountMinor AS delta
        FROM income_allocations a JOIN transactions t ON t.id = a.transactionId
        WHERE a.workspaceId = ? AND a.bucketId = ?
        UNION ALL
        SELECT t.date, -f.amountMinor AS delta
        FROM reserve_fulfillments f JOIN transactions t ON t.id = f.transactionId
        WHERE f.workspaceId = ? AND f.bucketId = ?
      ), dailyBalances AS (
        SELECT SUM(SUM(delta)) OVER (ORDER BY date) AS balance FROM events GROUP BY date
      )
      SELECT 1 FROM dailyBalances WHERE balance < 0 LIMIT 1
    `, workspaceId, bucketId, workspaceId, bucketId);
    if (shortfall) throw new Error("The gift exceeds the reserve available on that date");
  }
}

async function getTransactionFulfillments(tx: SqliteExecutor, transactionId: string) {
  return tx.getAll<LocalReserveFulfillment>("SELECT * FROM reserve_fulfillments WHERE transactionId = ?", transactionId);
}

function assertFulfillmentMatchesGift(gift: LocalTransaction, fulfillments: LocalReserveFulfillment[]) {
  if (gift.type !== "giving" || gift.status === "pending") {
    throw new Error("Select a cleared or reconciled giving transaction");
  }
  if (sumMinor(fulfillments.map(({ amountMinor }) => amountMinor)) > gift.amountMinor) {
    throw new Error("This gift does not have enough unlinked funds");
  }
}

async function linkGift(tx: SqliteExecutor, gift: LocalTransaction, bucketId: string, amountMinor?: number, note: string | null = null) {
  const bucketRow = await tx.getFirst<BucketRow>(`
    SELECT b.* FROM allocation_buckets b JOIN allocation_plans p ON p.id = b.planId
    WHERE b.workspaceId = ? AND b.id = ? AND p.isActive = 1 AND p.effectiveDate <= ?
  `, gift.workspaceId, bucketId, gift.date);
  const bucket = bucketRow && readBucket(bucketRow);
  if (!bucket || (!bucket.isTithe && !bucket.isGivingReserve)) throw new Error("Giving reserve not found on that date");
  const linked = await getTransactionFulfillments(tx, gift.id);
  const available = sumMinor([gift.amountMinor, ...linked.map(({ amountMinor }) => -amountMinor)]);
  const amount = amountMinor ?? available;
  if (amount <= 0) throw new Error("This gift does not have enough unlinked funds");
  const fulfillment = {
    id: randomId(), workspaceId: gift.workspaceId, transactionId: gift.id, bucketId, amountMinor: amount, note,
  };
  assertFulfillmentMatchesGift(gift, [...linked, fulfillment]);
  await insertFulfillment(tx, fulfillment);
  await assertReserveCoverage(tx, gift.workspaceId, [bucketId]);
  return fulfillment;
}

function transactionValues(input: LocalTransactionInput) {
  const { fulfillBucketId, ...row } = localTransactionInputSchema.parse(input);
  return {
    fulfillBucketId,
    values: {
      ...row,
      grossIncomeAmountMinor: row.grossIncomeAmountMinor ?? null,
      category: row.category ?? null,
      notes: row.notes ?? null,
    },
  };
}

export class SqliteFinanceRepository implements LocalFinanceRepository {
  constructor(private readonly db: SqliteExecutor, private readonly now = () => new Date()) {}

  async ensureDefaultWorkspace() {
    return this.db.withTransaction(async (tx) => {
      const existing = await tx.getFirst<LocalWorkspace>("SELECT * FROM workspaces ORDER BY rowid LIMIT 1");
      if (existing) return existing;
      const workspace = { ...workspaceInputSchema.parse({ name: "Personal" }), id: randomId(), createdAt: this.now().toISOString() };
      await saveWorkspace(tx, workspace);
      return workspace;
    });
  }

  getWorkspace(workspaceId: string) {
    return this.db.getFirst<LocalWorkspace>("SELECT * FROM workspaces WHERE id = ?", workspaceId);
  }

  listWorkspaces() {
    return this.db.getAll<LocalWorkspace>("SELECT * FROM workspaces ORDER BY name, rowid");
  }

  listAccounts(workspaceId: string) {
    return listAccounts(this.db, workspaceId, localDateKey(this.now()));
  }

  async createAccount(workspaceId: string, input: Parameters<LocalFinanceRepository["createAccount"]>[1]) {
    const data = accountInputSchema.parse(input);
    return this.db.withTransaction(async (tx) => {
      await requireWorkspace(tx, workspaceId);
      const account = { ...data, id: randomId(), workspaceId, createdAt: this.now().toISOString() };
      await insertAccount(tx, account);
      return account;
    });
  }

  async updateAccount(workspaceId: string, accountId: string, input: Parameters<LocalFinanceRepository["updateAccount"]>[2]) {
    const data = accountInputSchema.parse(input);
    return this.db.withTransaction(async (tx) => {
      const account = await requireAccount(tx, workspaceId, accountId);
      await tx.run(`
        UPDATE accounts SET name = ?, accountClass = ?, openingBalanceMinor = ? WHERE workspaceId = ? AND id = ?
      `, data.name, data.accountClass, data.openingBalanceMinor, workspaceId, accountId);
      return { ...account, ...data };
    });
  }

  async deleteAccount(workspaceId: string, accountId: string) {
    return this.db.withTransaction(async (tx) => {
      if (await tx.getFirst("SELECT 1 FROM transactions WHERE workspaceId = ? AND accountId = ? LIMIT 1", workspaceId, accountId)) {
        throw new Error("Remove or reassign this account's transactions before deleting it");
      }
      const result = await tx.run("DELETE FROM accounts WHERE workspaceId = ? AND id = ?", workspaceId, accountId);
      if (!result.changes) throw new Error("Account not found in this workspace");
    });
  }

  listTransactions(workspaceId: string) {
    return listTransactions(this.db, workspaceId);
  }

  async createTransaction(workspaceId: string, input: LocalTransactionInput) {
    const { fulfillBucketId, values } = transactionValues(input);
    return this.db.withTransaction(async (tx) => {
      await requireAccount(tx, workspaceId, values.accountId);
      const row = { ...values, id: randomId(), workspaceId, createdAt: this.now().toISOString() };
      await insertTransaction(tx, row);
      await allocateIncome(tx, row);
      if (fulfillBucketId) await linkGift(tx, row, fulfillBucketId, row.amountMinor, row.notes);
      return row;
    });
  }

  async updateTransaction(workspaceId: string, transactionId: string, input: LocalTransactionInput) {
    const { fulfillBucketId, values } = transactionValues(input);
    return this.db.withTransaction(async (tx) => {
      const original = await requireTransaction(tx, workspaceId, transactionId);
      await requireAccount(tx, workspaceId, values.accountId);
      const row = { ...original, ...values };
      const previousAllocations = await tx.getAll<LocalIncomeAllocation>(
        "SELECT * FROM income_allocations WHERE workspaceId = ? AND transactionId = ?", workspaceId, transactionId,
      );
      const previousFulfillments = await getTransactionFulfillments(tx, transactionId);
      await tx.run(`
        UPDATE transactions SET accountId = ?, type = ?, status = ?, amountMinor = ?, grossIncomeAmountMinor = ?,
          date = ?, category = ?, notes = ?, tags = ? WHERE workspaceId = ? AND id = ?
      `, ...transactionParams(row), workspaceId, transactionId);
      await tx.run("DELETE FROM income_allocations WHERE workspaceId = ? AND transactionId = ?", workspaceId, transactionId);
      const newBuckets = await allocateIncome(tx, row);
      if (fulfillBucketId !== undefined) {
        await tx.run("DELETE FROM reserve_fulfillments WHERE workspaceId = ? AND transactionId = ?", workspaceId, transactionId);
        if (fulfillBucketId) await linkGift(tx, row, fulfillBucketId, row.amountMinor, row.notes);
      } else if (previousFulfillments.length) {
        assertFulfillmentMatchesGift(row, previousFulfillments);
      }
      await assertReserveCoverage(tx, workspaceId, [
        ...previousAllocations.map(({ bucketId }) => bucketId),
        ...previousFulfillments.map(({ bucketId }) => bucketId),
        ...newBuckets,
      ]);
      return row;
    });
  }

  async deleteTransaction(workspaceId: string, transactionId: string) {
    return this.db.withTransaction(async (tx) => {
      const buckets = await tx.getAll<Pick<LocalIncomeAllocation, "bucketId">>(
        "SELECT bucketId FROM income_allocations WHERE workspaceId = ? AND transactionId = ?", workspaceId, transactionId,
      );
      const deleted = await tx.run("DELETE FROM transactions WHERE workspaceId = ? AND id = ?", workspaceId, transactionId);
      if (!deleted.changes) throw new Error("Transaction not found in this workspace");
      await assertReserveCoverage(tx, workspaceId, buckets.map(({ bucketId }) => bucketId));
    });
  }

  applyChristianStewardshipPreset(workspaceId: string, effectiveDate = localDateKey(this.now())) {
    const { name, presetKey, buckets } = CHRISTIAN_STEWARDSHIP_PRESET;
    return this.saveAllocationPlan(workspaceId, { name, presetKey, effectiveDate, buckets: [...buckets] });
  }

  async saveAllocationPlan(workspaceId: string, input: AllocationPlanInput): Promise<AllocationPlanWithBuckets> {
    const { buckets, ...data } = allocationPlanInputSchema.parse(input);
    return this.db.withTransaction(async (tx) => {
      await requireWorkspace(tx, workspaceId);
      const plan = { ...data, id: randomId(), workspaceId, createdAt: this.now().toISOString() };
      await insertPlan(tx, plan);
      const rows = buckets.map((bucket, sortOrder) => ({
        ...bucket,
        isGivingReserve: bucket.isTithe || bucket.isGivingReserve,
        id: randomId(), workspaceId, planId: plan.id, sortOrder,
      }));
      for (const row of rows) await insertBucket(tx, row);
      return { ...plan, buckets: rows };
    });
  }

  getActiveAllocationPlan(workspaceId: string, asOf = localDateKey(this.now())) {
    return this.db.withTransaction((tx) => getActivePlan(tx, workspaceId, asOf));
  }

  getBucketReserveSummaries(workspaceId: string, asOf = localDateKey(this.now())) {
    return getBucketSummaries(this.db, workspaceId, asOf);
  }

  async fulfillReserve(workspaceId: string, raw: ReserveFulfillmentInput) {
    const input = reserveFulfillmentInputSchema.parse(raw);
    return this.db.withTransaction(async (tx) => {
      if (input.transactionId) {
        const gift = await requireTransaction(tx, workspaceId, input.transactionId);
        return linkGift(tx, gift, input.bucketId, input.amountMinor, input.note ?? null);
      }
      const { accountId, date, amountMinor } = input;
      if (!accountId || !date || amountMinor === undefined) {
        throw new Error("Choose an account, date and amount to record a gift");
      }
      await requireAccount(tx, workspaceId, accountId);
      const gift: LocalTransaction = {
        id: randomId(), workspaceId, accountId, date, amountMinor, type: "giving", status: "cleared",
        category: "Giving", notes: input.note ?? null, tags: [], grossIncomeAmountMinor: null, createdAt: this.now().toISOString(),
      };
      await insertTransaction(tx, gift);
      return linkGift(tx, gift, input.bucketId, amountMinor, gift.notes);
    });
  }

  async getOverviewSummary(workspaceId: string): Promise<OverviewSummary> {
    const today = localDateKey(this.now());
    return this.db.withTransaction(async (tx) => {
      const workspace = await requireWorkspace(tx, workspaceId);
      const accounts = await listAccounts(tx, workspaceId, today);
      const totals = await tx.getAll<Pick<LocalTransaction, "type" | "amountMinor">>(`
        SELECT type, SUM(amountMinor) AS amountMinor FROM transactions
        WHERE workspaceId = ? AND date <= ? AND status <> 'pending' GROUP BY type
      `, workspaceId, today);
      const total = (type: LocalTransaction["type"]) => totals.find((row) => row.type === type)?.amountMinor ?? 0;
      const reserves = await getBucketSummaries(tx, workspaceId, today);
      const givingReservesOwedMinor = sumMinor(reserves
        .filter(({ bucket }) => bucket.isGivingReserve || bucket.isTithe)
        .map(({ remainingReserveMinor }) => remainingReserveMinor));
      const balanceFor = (accountClass: LocalAccount["accountClass"]) => sumMinor(
        accounts.filter((account) => account.accountClass === accountClass).map(({ balanceMinor }) => balanceMinor),
      );
      const assetsMinor = balanceFor("asset");
      return {
        workspace,
        assetsMinor,
        liabilitiesMinor: balanceFor("liability"),
        netPositionMinor: calculateNetPositionMinor(accounts),
        incomeMinor: total("income"),
        expenseMinor: total("expense"),
        givingMinor: total("giving"),
        givingReservesOwedMinor,
        safeToSpendMinor: sumMinor([assetsMinor, -givingReservesOwedMinor]),
        recentTransactions: await listTransactions(tx, workspaceId, 10),
      };
    });
  }

  exportWorkspaceSnapshot(workspaceId: string): Promise<WorkspaceBackupSnapshot> {
    return this.db.withTransaction(async (tx) => ({
      version: 1,
      workspace: await requireWorkspace(tx, workspaceId),
      accounts: await tx.getAll<LocalAccount>("SELECT * FROM accounts WHERE workspaceId = ? ORDER BY rowid", workspaceId),
      transactions: (await tx.getAll<TransactionRow>("SELECT * FROM transactions WHERE workspaceId = ? ORDER BY rowid", workspaceId)).map(readTransaction),
      allocationPlans: (await tx.getAll<PlanRow>("SELECT * FROM allocation_plans WHERE workspaceId = ? ORDER BY rowid", workspaceId)).map(readPlan),
      allocationBuckets: (await tx.getAll<BucketRow>("SELECT * FROM allocation_buckets WHERE workspaceId = ? ORDER BY rowid", workspaceId)).map(readBucket),
      incomeAllocations: await tx.getAll<LocalIncomeAllocation>("SELECT * FROM income_allocations WHERE workspaceId = ? ORDER BY rowid", workspaceId),
      reserveFulfillments: await tx.getAll<LocalReserveFulfillment>("SELECT * FROM reserve_fulfillments WHERE workspaceId = ? ORDER BY rowid", workspaceId),
    }));
  }

  async restoreWorkspaceSnapshot(raw: WorkspaceBackupSnapshot) {
    const {
      workspace, accounts, transactions, allocationPlans, allocationBuckets, incomeAllocations, reserveFulfillments,
    } = workspaceBackupSnapshotSchema.parse(raw);
    for (const plan of allocationPlans) {
      allocationPlanInputSchema.parse({ ...plan, buckets: allocationBuckets.filter(({ planId }) => planId === plan.id) });
    }
    const savedTransactions = new Map(transactions.map((transaction) => [transaction.id, transaction]));
    const savedBuckets = new Map(allocationBuckets.map((bucket) => [bucket.id, bucket]));
    const gifts = new Map<string, LocalReserveFulfillment[]>();
    for (const fulfillment of reserveFulfillments) {
      const bucket = savedBuckets.get(fulfillment.bucketId);
      if (!bucket || (!bucket.isGivingReserve && !bucket.isTithe)) throw new Error("Backup contains an invalid giving reserve");
      const linked = gifts.get(fulfillment.transactionId) ?? [];
      linked.push(fulfillment);
      gifts.set(fulfillment.transactionId, linked);
    }
    for (const [transactionId, fulfillments] of gifts) {
      const gift = savedTransactions.get(transactionId);
      if (!gift) throw new Error("Backup contains a missing giving transaction");
      assertFulfillmentMatchesGift(gift, fulfillments);
    }
    for (const { transactionId } of incomeAllocations) {
      const source = savedTransactions.get(transactionId);
      if (!source || source.type !== "income" || source.status === "pending") {
        throw new Error("Backup contains an invalid income allocation");
      }
    }
    return this.db.withTransaction(async (tx) => {
      for (const table of ["transactions", "accounts", "allocation_plans"]) {
        await tx.run(`DELETE FROM ${table} WHERE workspaceId = ?`, workspace.id);
      }
      await saveWorkspace(tx, workspace);
      for (const row of accounts) await insertAccount(tx, row);
      for (const row of transactions) await insertTransaction(tx, row);
      for (const row of allocationPlans) await insertPlan(tx, row);
      for (const row of allocationBuckets) await insertBucket(tx, row);
      for (const row of incomeAllocations) await insertAllocation(tx, row);
      for (const row of reserveFulfillments) await insertFulfillment(tx, row);
      await assertReserveCoverage(tx, workspace.id, reserveFulfillments.map(({ bucketId }) => bucketId));
      return workspace;
    });
  }
}

async function saveWorkspace(tx: SqliteExecutor, row: LocalWorkspace) {
  await tx.run(`
    INSERT INTO workspaces (id, name, currency, createdAt) VALUES (?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, currency = excluded.currency, createdAt = excluded.createdAt
  `, row.id, row.name, row.currency, row.createdAt);
}
