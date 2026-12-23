import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { eq } from "drizzle-orm";

// Integration tests: they need a migrated Postgres. The modules below connect
// at import time, so they are loaded lazily and the suite skips itself when
// DATABASE_URL is absent (same pattern as categories.regression.test.ts).
type Db = typeof import("@/db/client").db;
type Schema = typeof import("@/db/schema");
type StatementsService = typeof import("./debt-statements");

let db: Db;
let users: Schema["users"];
let workspaces: Schema["workspaces"];
let debtsCredits: Schema["debtsCredits"];
let debtStatements: Schema["debtStatements"];
let statementsService: StatementsService;

async function loadDeps() {
  const [client, schema, service] = await Promise.all([
    import("@/db/client"),
    import("@/db/schema"),
    import("./debt-statements"),
  ]);
  db = client.db;
  users = schema.users;
  workspaces = schema.workspaces;
  debtsCredits = schema.debtsCredits;
  debtStatements = schema.debtStatements;
  statementsService = service;
}

async function createTempDebt(debtType: typeof debtsCredits.$inferInsert["debtType"] = "credit_card") {
  const userId = crypto.randomUUID();
  const suffix = userId.slice(0, 8);
  await db.insert(users).values({
    id: userId,
    name: `test-user-${suffix}`,
    email: `test-${suffix}@example.com`,
  });
  const workspaceId = crypto.randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    userId,
    name: "Personal",
    type: "personal",
    isDefault: true,
  });
  const debtId = crypto.randomUUID();
  await db.insert(debtsCredits).values({
    id: debtId,
    userId,
    workspaceId,
    name: "Test card",
    debtType,
    currentBalance: "2500",
    interestRate: "24.90",
  });
  return { userId, workspaceId, debtId };
}

async function cleanupUser(userId: string) {
  await db.delete(users).where(eq(users.id, userId));
}

const baseStatement = {
  periodStart: "2026-05-01",
  periodEnd: "2026-05-31",
  statementDate: "2026-05-31",
  openingBalance: 2500,
  closingBalance: 2400,
};

const splitBuckets = [
  {
    type: "balance_transfer" as const,
    label: "0% until March",
    balanceSubjectToInterest: 2000,
    interestCharged: 0,
    apr: 0,
  },
  {
    type: "purchases" as const,
    balanceSubjectToInterest: 500,
    interestCharged: 10,
    apr: 24.9,
  },
];

describe(
  "debt statements interest breakdown",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    before(loadDeps);

    it("backfills older loan statements using their stored principal and interest paid", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt("loan");
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          openingBalance: 9800,
          closingBalance: 9560,
          principalPaid: 240,
          interestPaid: 61.38,
        });
        const [before] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(before.paymentToRecord, 301.38);
        const payment = await statementsService.recordStatementPayment(workspaceId, debtId, created.id);
        assert.equal(Number(payment?.amount), 301.38);
        const [after] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(after.residual, 0);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("reconciles overlapping statements without counting each other's estimates", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await statementsService.createPayment(workspaceId, debtId, { amount: 20, paidAt: "2026-05-28" });
        const evidence = { amount: 100, credits: 0, interestAdjustment: 0 };
        const first = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement, paymentEvidence: evidence, recordStatementPayment: true,
        });
        const second = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement, periodStart: "2026-05-25", periodEnd: "2026-06-30",
          statementDate: "2026-06-30", paymentEvidence: evidence, recordStatementPayment: true,
        });
        const payments = await statementsService.listPayments(workspaceId, debtId);
        assert.equal(payments.find((p) => p.statementId === first.id)?.amount, 80);
        assert.equal(payments.find((p) => p.statementId === second.id)?.amount, 80);
        for (const statement of await statementsService.listStatements(workspaceId, debtId)) {
          assert.equal(statement.paymentsInPeriod, 100);
          assert.equal(statement.residual, 0);
          assert.equal(await statementsService.recordStatementPayment(workspaceId, debtId, statement.id), null);
        }
        await statementsService.createPayment(workspaceId, debtId, { amount: 30, paidAt: "2026-05-29" });
        for (const statement of await statementsService.listStatements(workspaceId, debtId)) {
          assert.equal(statement.paymentsInPeriod, 100);
          assert.equal(statement.residual, 0);
        }
      } finally {
        await cleanupUser(userId);
      }
    });

    it("removes only the linked estimate when its statement is deleted", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await statementsService.createPayment(workspaceId, debtId, { amount: 30, paidAt: "2026-05-13" });
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          paymentEvidence: { amount: 100, credits: 0, interestAdjustment: 0 },
          recordStatementPayment: true,
        });
        assert.equal((await statementsService.listPayments(workspaceId, debtId)).length, 2);
        await statementsService.removeStatement(workspaceId, debtId, created.id);
        await statementsService.createPayment(workspaceId, debtId, { amount: 70, paidAt: "2026-05-20" });
        assert.deepEqual((await statementsService.listPayments(workspaceId, debtId)).map((p) => p.amount), [70, 30]);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("does not book payment evidence that leaves a statement gap on import", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          paymentEvidence: { amount: 75, credits: 10, interestAdjustment: 0 },
          recordStatementPayment: true,
        });
        assert.equal((await statementsService.listPayments(workspaceId, debtId)).length, 0);
        assert.equal(await statementsService.recordStatementPayment(workspaceId, debtId, created.id), null);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("records only the missing cash payment and replaces the estimate with later dated payments", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await statementsService.createPayment(workspaceId, debtId, { amount: 30, paidAt: "2026-05-13" });
        await statementsService.createPayment(workspaceId, debtId, { amount: 10, paidAt: "2026-04-30" });
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          paymentEvidence: { amount: 90, credits: 10, interestAdjustment: 0 },
          recordStatementPayment: true,
        });
        let payments = await statementsService.listPayments(workspaceId, debtId);
        assert.deepEqual(payments.map(({ amount, paidAt, statementId }) => ({ amount, paidAt, statementId })), [
          { amount: 60, paidAt: "2026-05-31", statementId: created.id },
          { amount: 30, paidAt: "2026-05-13", statementId: null },
          { amount: 10, paidAt: "2026-04-30", statementId: null },
        ]);
        await statementsService.createPayment(workspaceId, debtId, { amount: 25, paidAt: "2026-05-20" });
        payments = await statementsService.listPayments(workspaceId, debtId);
        assert.equal(payments.find((payment) => payment.statementId === created.id)?.amount, 35);
        await statementsService.createPayment(workspaceId, debtId, { amount: 35, paidAt: "2026-05-21" });
        payments = await statementsService.listPayments(workspaceId, debtId);
        assert.ok(payments.every((payment) => payment.statementId == null));
        const [statement] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(statement.paymentsInPeriod, 90);
        assert.equal(statement.residual, 0);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("does not record a second payment when the printed amount already matches within a penny", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await statementsService.createPayment(workspaceId, debtId, { amount: 99.99, paidAt: "2026-05-13" });
        await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          paymentEvidence: { amount: 100, credits: 0, interestAdjustment: 0 },
          recordStatementPayment: true,
        });
        const [statement] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(statement.paymentToRecord, 0);
        assert.equal((await statementsService.listPayments(workspaceId, debtId)).length, 1);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("backfills a corroborated legacy statement once, but never assumes a generic residual is cash", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, baseStatement);
        assert.equal(await statementsService.recordStatementPayment(workspaceId, debtId, created.id), null);
        await statementsService.updateStatement(workspaceId, debtId, created.id, {
          notes: "Payments: £90.00; Credits: £10.00; Monthly spend limit: £5,000.00",
        });
        const [before] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(before.paymentToRecord, 90);
        const attempts = await Promise.all([
          statementsService.recordStatementPayment(workspaceId, debtId, created.id),
          statementsService.recordStatementPayment(workspaceId, debtId, created.id),
        ]);
        assert.equal(attempts.filter(Boolean).length, 1);
        const [after] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(after.paymentToRecord, 0);
        assert.equal(after.residual, 0);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("keeps a declined import payment available to record later without booking credits as cash", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          paymentEvidence: { amount: 85, credits: 15, interestAdjustment: 0 },
          recordStatementPayment: false,
        });
        assert.equal((await statementsService.listPayments(workspaceId, debtId)).length, 0);
        const [statement] = await statementsService.listStatements(workspaceId, debtId);
        assert.equal(statement.paymentToRecord, 85);
        const payment = await statementsService.recordStatementPayment(workspaceId, debtId, created.id);
        assert.equal(Number(payment?.amount), 85);
        assert.equal(payment?.paidAt, baseStatement.periodEnd);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("create with a breakdown stores jsonb and sum-derived columns", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          // Client totals disagree with the sums; sums must win.
          interestCharged: 999,
          balanceSubjectToInterest: 1,
          interestBreakdown: splitBuckets,
        });

        assert.strictEqual(Number(created.interestCharged), 10);
        assert.strictEqual(Number(created.balanceSubjectToInterest), 2500);

        const [row] = await db
          .select()
          .from(debtStatements)
          .where(eq(debtStatements.id, created.id));
        assert.ok(Array.isArray(row.interestBreakdown));
        assert.strictEqual(row.interestBreakdown?.length, 2);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("create without a breakdown stores null and keeps the sent totals", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          interestCharged: 12.5,
          balanceSubjectToInterest: 800,
        });

        assert.strictEqual(Number(created.interestCharged), 12.5);
        assert.strictEqual(Number(created.balanceSubjectToInterest), 800);
        assert.strictEqual(created.interestBreakdown, null);

        // An empty array also means "no split".
        const second = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          periodStart: "2026-06-01",
          periodEnd: "2026-06-30",
          statementDate: "2026-06-30",
          interestBreakdown: [],
        });
        assert.strictEqual(second.interestBreakdown, null);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("update replaces a breakdown and re-derives the totals", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          interestBreakdown: splitBuckets,
        });

        const updated = await statementsService.updateStatement(workspaceId, debtId,
          created.id,
          {
            interestBreakdown: [
              {
                type: "cash_advance",
                balanceSubjectToInterest: 300,
                interestCharged: 9,
                apr: 29.9,
              },
            ],
          },
        );

        assert.strictEqual(Number(updated.interestCharged), 9);
        assert.strictEqual(Number(updated.balanceSubjectToInterest), 300);
        const breakdown = updated.interestBreakdown as unknown[];
        assert.strictEqual(breakdown.length, 1);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("patching the totals alone cannot drift from a stored split", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          interestBreakdown: splitBuckets,
        });

        // No breakdown in the patch, so the stored one still governs: these
        // totals must be ignored rather than left contradicting the lines.
        const updated = await statementsService.updateStatement(workspaceId, debtId,
          created.id,
          { interestCharged: 999, balanceSubjectToInterest: 7 },
        );

        assert.strictEqual(Number(updated.interestCharged), 10);
        assert.strictEqual(Number(updated.balanceSubjectToInterest), 2500);
        assert.strictEqual((updated.interestBreakdown as unknown[]).length, 2);

        // Unrelated fields still patch normally, totals still held to the split.
        const renotes = await statementsService.updateStatement(workspaceId, debtId,
          created.id,
          { notes: "checked against the paper statement" },
        );
        assert.strictEqual(Number(renotes.interestCharged), 10);
        assert.strictEqual(renotes.notes, "checked against the paper statement");
      } finally {
        await cleanupUser(userId);
      }
    });

    it("update with null clears the split and keeps patched totals", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        const created = await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          interestBreakdown: splitBuckets,
        });

        const updated = await statementsService.updateStatement(workspaceId, debtId,
          created.id,
          { interestBreakdown: null, interestCharged: 15 },
        );

        assert.strictEqual(updated.interestBreakdown, null);
        assert.strictEqual(Number(updated.interestCharged), 15);
      } finally {
        await cleanupUser(userId);
      }
    });

    it("rejects invalid breakdowns", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await assert.rejects(() =>
          statementsService.createStatement(workspaceId, debtId, {
            ...baseStatement,
            interestBreakdown: [
              // Deliberately invalid type to prove zod rejects it at runtime.
              { type: "mortgage", balanceSubjectToInterest: 1, interestCharged: 1 },
            ] as unknown as Parameters<typeof statementsService.createStatement>[2]["interestBreakdown"],
          }),
        );
        await assert.rejects(() =>
          statementsService.createStatement(workspaceId, debtId, {
            ...baseStatement,
            interestBreakdown: Array.from({ length: 9 }, () => ({
              type: "other" as const,
              balanceSubjectToInterest: 1,
              interestCharged: 1,
            })),
          }),
        );
      } finally {
        await cleanupUser(userId);
      }
    });

    it("list enriches buckets with rates and keeps the blended statement rate", async () => {
      const { userId, workspaceId, debtId } = await createTempDebt();
      try {
        await statementsService.createStatement(workspaceId, debtId, {
          ...baseStatement,
          interestBreakdown: splitBuckets,
        });

        const [statement] = await statementsService.listStatements(workspaceId, debtId);
        assert.ok(statement);

        // Blended: exact, because the summed basis is printed, not estimated.
        assert.ok(statement.rate);
        assert.strictEqual(statement.rate.estimated, false);
        assert.strictEqual(statement.rate.basis, 2500);

        assert.ok(statement.interestBreakdown);
        const [bt, purchases] = statement.interestBreakdown;

        // 0% line: zero interest on a real basis.
        assert.ok(bt.rate);
        assert.strictEqual(bt.rate.annualisedPercent, 0);
        assert.strictEqual(bt.rateVariance, 0); // 0 - apr 0
        assert.strictEqual(bt.label, "0% until March");

        // 2% monthly on £500 compounds well above the 24.9% APR.
        assert.ok(purchases.rate);
        assert.strictEqual(purchases.rate.basis, 500);
        assert.ok(purchases.rateVariance !== null && purchases.rateVariance > 1);
        assert.strictEqual(purchases.label, null);
      } finally {
        await cleanupUser(userId);
      }
    });
  },
);
