import { and, asc, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { debtsCredits, debtStatements, debtPayments } from "@/db/schema";
import {
  idSchema,
  workspaceIdSchema,
  debtStatementCreateSchema,
  debtStatementUpdateSchema,
  debtPaymentCreateSchema,
} from "./validation";
import { ownerUserId } from "./workspaces";
import {
  deriveRate,
  deriveBucketRate,
  forecastMinimumPayment,
  getPaymentWindowStart,
  getRateVariance,
  getStatementResidual,
  isResidualSignificant,
  isRevolvingDebt,
  normaliseInterestBreakdown,
  sumInterestBreakdown,
  type InterestBucket,
} from "@/lib/debt-interest";
import { syncCurrentBalance } from "./debts-credits";
import {
  getLegacyStatementPayment,
  getReconciledPaymentShortfall,
  toCents,
  type StatementPaymentEvidence,
} from "@/lib/debt-statement-payments";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface StatementInput {
  periodStart: string;
  periodEnd: string;
  statementDate: string;
  dueDate?: string | null;
  openingBalance: number;
  closingBalance: number;
  interestCharged?: number;
  feesCharged?: number;
  newSpending?: number | null;
  minimumPayment?: number | null;
  balanceSubjectToInterest?: number | null;
  interestBreakdown?: InterestBucket[] | null;
  principalPaid?: number | null;
  interestPaid?: number | null;
  notes?: string | null;
}

type StatementCreateInput = StatementInput & {
  paymentEvidence?: StatementPaymentEvidence;
  recordStatementPayment?: boolean;
  /** Sets the debt's own flag alongside the statement; omit to leave it alone. */
  paymentsInTransactions?: boolean;
};
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type StatementUpdateInput = Partial<StatementInput>;

export interface PaymentInput {
  amount: number;
  paidAt: string;
  notes?: string | null;
}

/** A stored bucket enriched with the rate it implies for the statement period. */
export interface EnrichedInterestBucket extends InterestBucket {
  label: string | null;
  apr: number | null;
  rate: ReturnType<typeof deriveBucketRate>;
  rateVariance: number | null;
}

function genId() {
  return crypto.randomUUID();
}

function num(value: string | null): number | null {
  return value == null ? null : Number(value);
}

function reconcileStatementPayment(
  row: typeof debtStatements.$inferSelect,
  paymentsInPeriod: number,
  debtType: typeof debtsCredits.$inferSelect["debtType"],
) {
  const figures = {
    openingBalance: Number(row.openingBalance),
    closingBalance: Number(row.closingBalance),
    interestCharged: Number(row.interestCharged),
    feesCharged: Number(row.feesCharged),
    newSpending: num(row.newSpending),
  };
  const residualWith = (payment: number, evidence?: StatementPaymentEvidence | null) =>
    getStatementResidual({
      ...figures,
      interestCharged: figures.interestCharged || (evidence?.interestAdjustment ?? 0),
      paymentsInPeriod: payment + (evidence?.credits ?? 0),
    });
  const loan = debtType === "loan" || debtType === "mortgage"
    ? {
        principalPaid: num(row.principalPaid),
        interestPaid: num(row.interestPaid),
        interestCharged: figures.interestCharged || null,
      }
    : undefined;
  const legacy = row.paymentEvidence == null ? getLegacyStatementPayment(row.notes, loan) : null;
  const evidence = row.paymentEvidence ?? (
    legacy?.amount != null && Math.abs(toCents(residualWith(legacy.amount, legacy))) <= 1 ? legacy : null
  );
  const residual = residualWith(paymentsInPeriod, evidence);
  return {
    residual,
    paymentToRecord: getReconciledPaymentShortfall(evidence?.amount ?? null, paymentsInPeriod, residual),
  };
}

async function lockDebt(tx: Tx, workspaceId: string, debtId: string) {
  const [row] = await tx.select({ id: debtsCredits.id }).from(debtsCredits)
    .where(and(eq(debtsCredits.id, debtId), eq(debtsCredits.workspaceId, workspaceId)))
    .for("update");
  if (!row) throw new Error("Debt/credit not found or unauthorized");
}

async function getPaymentsTotal(tx: Tx, statement: typeof debtStatements.$inferSelect) {
  const [row] = await tx.select({
    total: sql<string>`coalesce(sum(${debtPayments.amount}), 0)`,
  }).from(debtPayments).where(and(
    eq(debtPayments.debtId, statement.debtId),
    gte(debtPayments.paidAt, statement.periodStart), lte(debtPayments.paidAt, statement.periodEnd),
    or(isNull(debtPayments.statementId), eq(debtPayments.statementId, statement.id)),
  ));
  return Number(row.total);
}

/** Verify the debt belongs to this workspace, returning the fields callers need. */
async function assertInWorkspace(workspaceId: string, debtId: string) {
  const [debt] = await db
    .select({
      id: debtsCredits.id,
      debtType: debtsCredits.debtType,
      interestRate: debtsCredits.interestRate,
      minPaymentPercent: debtsCredits.minPaymentPercent,
      minPaymentFloor: debtsCredits.minPaymentFloor,
    })
    .from(debtsCredits)
    .where(and(eq(debtsCredits.id, debtId), eq(debtsCredits.workspaceId, workspaceId)))
    .limit(1);

  if (!debt) throw new Error("Debt/credit not found or unauthorized");
  return debt;
}

// ─── Statements ──────────────────────────────────────────────────────────────

/**
 * List statements newest-first, each enriched with its derived rate and the
 * residual between its recorded figures and its closing balance.
 */
export async function listStatements(workspaceId: string, debtId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  const debt = await assertInWorkspace(workspaceId, debtId);

  const rows = await db
    .select()
    .from(debtStatements)
    .where(eq(debtStatements.debtId, debtId))
    .orderBy(desc(debtStatements.periodEnd));

  const payments = await db
    .select({ amount: debtPayments.amount, paidAt: debtPayments.paidAt, statementId: debtPayments.statementId })
    .from(debtPayments)
    .where(eq(debtPayments.debtId, debtId));

  return rows.map((row) => {
    const openingBalance = Number(row.openingBalance);
    const closingBalance = Number(row.closingBalance);
    const interestCharged = Number(row.interestCharged);
    const feesCharged = Number(row.feesCharged);

    const paymentsInPeriod = payments
      .filter((p) => (p.statementId == null || p.statementId === row.id) &&
        p.paidAt >= row.periodStart && p.paidAt <= row.periodEnd)
      .reduce((sum, p) => sum + Number(p.amount), 0);

    const rate = deriveRate({
      openingBalance,
      closingBalance,
      interestCharged,
      balanceSubjectToInterest: num(row.balanceSubjectToInterest),
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
    });

    const { residual, paymentToRecord } = reconcileStatementPayment(row, paymentsInPeriod, debt.debtType);

    const interestBreakdown: EnrichedInterestBucket[] | null =
      row.interestBreakdown?.map((bucket) => {
        const bucketRate = deriveBucketRate(bucket, row.periodStart, row.periodEnd);
        return {
          ...bucket,
          label: bucket.label ?? null,
          apr: bucket.apr ?? null,
          rate: bucketRate,
          rateVariance: getRateVariance(bucketRate, bucket.apr),
        };
      }) ?? null;

    return {
      ...row,
      openingBalance,
      closingBalance,
      interestCharged,
      feesCharged,
      newSpending: num(row.newSpending),
      minimumPayment: num(row.minimumPayment),
      balanceSubjectToInterest: num(row.balanceSubjectToInterest),
      interestBreakdown,
      principalPaid: num(row.principalPaid),
      interestPaid: num(row.interestPaid),
      paymentsInPeriod,
      rate,
      advertisedApr: num(debt.interestRate),
      residual,
      paymentToRecord,
      residualSignificant: isResidualSignificant(residual, closingBalance),
    };
  });
}

/**
 * Values to prefill a new statement from the previous one, so closing a cycle
 * asks for three numbers rather than ten.
 */
export async function getStatementDraft(workspaceId: string, debtId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  const debt = await assertInWorkspace(workspaceId, debtId);

  const [previous] = await db
    .select()
    .from(debtStatements)
    .where(eq(debtStatements.debtId, debtId))
    .orderBy(desc(debtStatements.periodEnd))
    .limit(1);

  const [current] = await db
    .select({ currentBalance: debtsCredits.currentBalance })
    .from(debtsCredits)
    .where(eq(debtsCredits.id, debtId))
    .limit(1);

  if (!previous) {
    return {
      periodStart: null,
      openingBalance: Number(current?.currentBalance ?? 0),
      suggestedMinimum: null,
      hasPrevious: false,
    };
  }

  const openingBalance = Number(previous.closingBalance);
  const dayAfter = new Date(`${previous.periodEnd}T00:00:00Z`);
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);

  return {
    periodStart: dayAfter.toISOString().slice(0, 10),
    openingBalance,
    suggestedMinimum: forecastMinimumPayment(
      openingBalance,
      Number(previous.interestCharged),
      Number(previous.feesCharged),
      {
        percent: num(debt.minPaymentPercent),
        floor: num(debt.minPaymentFloor),
      },
    ),
    hasPrevious: true,
  };
}

export async function createStatement(workspaceId: string, debtId: string, input: StatementCreateInput) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  const parsed = debtStatementCreateSchema.parse(input);
  const debt = await assertInWorkspace(workspaceId, debtId);
  const userId = await ownerUserId(workspaceId);

  // When a split is supplied the buckets are the source of truth: statement
  // totals are their sums, whatever the client sent.
  const breakdown = normaliseInterestBreakdown(parsed.interestBreakdown);
  const sums = breakdown ? sumInterestBreakdown(breakdown) : null;

  const now = new Date();
  return db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    const [inserted] = await tx
      .insert(debtStatements)
      .values({
        id: genId(),
        debtId,
        userId,
        periodStart: parsed.periodStart,
        periodEnd: parsed.periodEnd,
        statementDate: parsed.statementDate,
        dueDate: parsed.dueDate ?? null,
        openingBalance: String(parsed.openingBalance),
        closingBalance: String(parsed.closingBalance),
        interestCharged: String(sums?.interestCharged ?? parsed.interestCharged),
        feesCharged: String(parsed.feesCharged),
        newSpending: parsed.newSpending != null ? String(parsed.newSpending) : null,
        minimumPayment: parsed.minimumPayment != null ? String(parsed.minimumPayment) : null,
        balanceSubjectToInterest:
          sums != null
            ? String(sums.balanceSubjectToInterest)
            : parsed.balanceSubjectToInterest != null
              ? String(parsed.balanceSubjectToInterest)
              : null,
        interestBreakdown: breakdown,
        principalPaid: parsed.principalPaid != null ? String(parsed.principalPaid) : null,
        interestPaid: parsed.interestPaid != null ? String(parsed.interestPaid) : null,
        notes: parsed.notes ?? null,
        paymentEvidence: parsed.paymentEvidence ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (parsed.recordStatementPayment && parsed.paymentEvidence?.amount != null) {
      const paid = await getPaymentsTotal(tx, inserted);
      const { paymentToRecord: missing } = reconcileStatementPayment(inserted, paid, debt.debtType);
      if (missing > 0) await insertPayment(tx, debtId, userId, {
        amount: missing, paidAt: parsed.periodEnd, notes: "Recorded from statement",
      }, inserted.id);
    }

    if (parsed.paymentsInTransactions !== undefined) {
      await tx
        .update(debtsCredits)
        .set({ paymentsInTransactions: parsed.paymentsInTransactions, updatedAt: now })
        .where(and(eq(debtsCredits.id, debtId), eq(debtsCredits.workspaceId, workspaceId)));
    }

    await syncCurrentBalance(tx, workspaceId, debtId);
    return inserted;
  });
}

export async function updateStatement(
  workspaceId: string,
  debtId: string,
  statementId: string,
  input: StatementUpdateInput,
) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  idSchema.parse(statementId);
  const parsed = debtStatementUpdateSchema.parse(input);
  await assertInWorkspace(workspaceId, debtId);

  const [existing] = await db
    .select({
      id: debtStatements.id,
      periodStart: debtStatements.periodStart,
      periodEnd: debtStatements.periodEnd,
      interestBreakdown: debtStatements.interestBreakdown,
    })
    .from(debtStatements)
    .where(and(eq(debtStatements.id, statementId), eq(debtStatements.debtId, debtId)))
    .limit(1);

  if (!existing) throw new Error("Statement not found or unauthorized");

  // The check constraint only sees the final row, so validate the merged period.
  const periodStart = parsed.periodStart ?? existing.periodStart;
  const periodEnd = parsed.periodEnd ?? existing.periodEnd;
  if (periodEnd < periodStart) {
    throw new Error("period end must not be before period start");
  }

  // A provided breakdown replaces the whole split; null or [] clears it.
  //
  // Whichever split ends up in force — patched here or already stored — is the
  // source of truth for the totals. Re-deriving from the stored one matters:
  // otherwise a patch of `interestCharged` alone would leave the statement
  // claiming an interest figure its own APR lines contradict.
  const breakdownProvided = parsed.interestBreakdown !== undefined;
  const breakdown = breakdownProvided
    ? normaliseInterestBreakdown(parsed.interestBreakdown)
    : undefined;
  const sums = sumInterestBreakdown(
    breakdownProvided ? breakdown : existing.interestBreakdown,
  );

  const str = (v: number | null | undefined) => (v != null ? String(v) : null);

  return db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    const [row] = await tx
      .update(debtStatements)
      .set({
        ...(parsed.periodStart !== undefined && { periodStart: parsed.periodStart }),
        ...(parsed.periodEnd !== undefined && { periodEnd: parsed.periodEnd }),
        ...(parsed.statementDate !== undefined && { statementDate: parsed.statementDate }),
        ...(parsed.dueDate !== undefined && { dueDate: parsed.dueDate ?? null }),
        ...(parsed.openingBalance !== undefined && {
          openingBalance: String(parsed.openingBalance),
        }),
        ...(parsed.closingBalance !== undefined && {
          closingBalance: String(parsed.closingBalance),
        }),
        ...(parsed.interestCharged !== undefined && {
          interestCharged: String(parsed.interestCharged),
        }),
        ...(parsed.feesCharged !== undefined && { feesCharged: String(parsed.feesCharged) }),
        ...(parsed.newSpending !== undefined && { newSpending: str(parsed.newSpending) }),
        ...(parsed.minimumPayment !== undefined && {
          minimumPayment: str(parsed.minimumPayment),
        }),
        ...(parsed.balanceSubjectToInterest !== undefined && {
          balanceSubjectToInterest: str(parsed.balanceSubjectToInterest),
        }),
        // After the plain totals so the bucket sums win over anything patched.
        ...(breakdownProvided && { interestBreakdown: breakdown ?? null }),
        ...(sums != null && { interestCharged: String(sums.interestCharged) }),
        ...(sums != null && {
          balanceSubjectToInterest: String(sums.balanceSubjectToInterest),
        }),
        ...(parsed.principalPaid !== undefined && { principalPaid: str(parsed.principalPaid) }),
        ...(parsed.interestPaid !== undefined && { interestPaid: str(parsed.interestPaid) }),
        ...(parsed.notes !== undefined && { notes: parsed.notes ?? null }),
        updatedAt: new Date(),
      })
      .where(and(eq(debtStatements.id, statementId), eq(debtStatements.debtId, debtId)))
      .returning();

    await syncCurrentBalance(tx, workspaceId, debtId);
    return row;
  });
}

export async function removeStatement(workspaceId: string, debtId: string, statementId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  idSchema.parse(statementId);
  await assertInWorkspace(workspaceId, debtId);

  await db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    await tx.delete(debtPayments).where(and(
      eq(debtPayments.statementId, statementId), eq(debtPayments.debtId, debtId),
    ));
    const deleted = await tx
      .delete(debtStatements)
      .where(and(eq(debtStatements.id, statementId), eq(debtStatements.debtId, debtId)))
      .returning({ id: debtStatements.id });

    if (deleted.length === 0) throw new Error("Statement not found or unauthorized");

    await syncCurrentBalance(tx, workspaceId, debtId);
  });
}

// ─── Payments ────────────────────────────────────────────────────────────────

export async function listPayments(workspaceId: string, debtId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  await assertInWorkspace(workspaceId, debtId);

  const rows = await db
    .select()
    .from(debtPayments)
    .where(eq(debtPayments.debtId, debtId))
    .orderBy(desc(debtPayments.paidAt), desc(debtPayments.createdAt));

  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

export async function createPayment(workspaceId: string, debtId: string, input: PaymentInput) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  const parsed = debtPaymentCreateSchema.parse(input);
  await assertInWorkspace(workspaceId, debtId);
  const userId = await ownerUserId(workspaceId);

  return db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    const statementPayments = await tx.select({
      id: debtPayments.id, amount: debtPayments.amount, statementId: debtStatements.id,
    })
      .from(debtPayments).innerJoin(debtStatements, eq(debtPayments.statementId, debtStatements.id))
      .where(and(
        eq(debtPayments.debtId, debtId),
        lte(debtStatements.periodStart, parsed.paidAt),
        gte(debtStatements.periodEnd, parsed.paidAt),
      )).orderBy(asc(debtStatements.periodEnd), asc(debtPayments.id));
    const remainingByStatement = new Map<string, number>();
    for (const payment of statementPayments) {
      const remaining = remainingByStatement.get(payment.statementId) ?? toCents(parsed.amount);
      if (remaining <= 0) continue;
      const amount = toCents(Number(payment.amount));
      if (remaining >= amount) {
        await tx.delete(debtPayments).where(eq(debtPayments.id, payment.id));
        remainingByStatement.set(payment.statementId, remaining - amount);
      } else {
        await tx.update(debtPayments).set({ amount: String((amount - remaining) / 100) })
          .where(eq(debtPayments.id, payment.id));
        remainingByStatement.set(payment.statementId, 0);
      }
    }
    return insertPayment(tx, debtId, userId, parsed);
  });
}

async function insertPayment(tx: Tx, debtId: string, userId: string, input: PaymentInput, statementId?: string) {
  const [row] = await tx
    .insert(debtPayments)
    .values({
      id: genId(),
      debtId,
      userId,
      amount: String(input.amount),
      paidAt: input.paidAt,
      notes: input.notes ?? null,
      statementId,
      createdAt: new Date(),
    })
    .returning();

  return row;
}

export async function recordStatementPayment(workspaceId: string, debtId: string, statementId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  idSchema.parse(statementId);
  const debt = await assertInWorkspace(workspaceId, debtId);
  const userId = await ownerUserId(workspaceId);
  return db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    const [statement] = await tx.select().from(debtStatements).where(and(
      eq(debtStatements.id, statementId), eq(debtStatements.debtId, debtId),
    ));
    if (!statement) throw new Error("Statement not found or unauthorized");
    const paid = await getPaymentsTotal(tx, statement);
    const { paymentToRecord } = reconcileStatementPayment(statement, paid, debt.debtType);
    if (paymentToRecord === 0) return null;
    return insertPayment(tx, debtId, userId, {
      amount: paymentToRecord, paidAt: statement.periodEnd, notes: "Recorded from statement",
    }, statementId);
  });
}

export async function removePayment(workspaceId: string, debtId: string, paymentId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(debtId);
  idSchema.parse(paymentId);
  await assertInWorkspace(workspaceId, debtId);

  await db.transaction(async (tx) => {
    await lockDebt(tx, workspaceId, debtId);
    const deleted = await tx
      .delete(debtPayments)
      .where(and(eq(debtPayments.id, paymentId), eq(debtPayments.debtId, debtId)))
      .returning({ id: debtPayments.id });
    if (deleted.length === 0) throw new Error("Payment not found or unauthorized");
  });
}

// ─── Cross-debt reporting ────────────────────────────────────────────────────

/**
 * Total interest and fees charged across a workspace in a date range.
 *
 * This is deliberately NOT added to expense totals. Sika counts the cash that
 * leaves your bank (the debt payment, or the transactions that already record
 * it) as the expense; interest is already inside that figure. Reporting it as a
 * second expense line would double-count it. It is a cost-of-borrowing metric,
 * reported on its own.
 */
export async function getCostOfBorrowing(
  workspaceId: string,
  range: { startDate: string; endDate: string },
) {
  workspaceIdSchema.parse(workspaceId);

  const [result] = await db
    .select({
      interest: sql<string>`coalesce(sum(${debtStatements.interestCharged}), 0)`,
      fees: sql<string>`coalesce(sum(${debtStatements.feesCharged}), 0)`,
      statements: sql<number>`count(*)`,
    })
    .from(debtStatements)
    .innerJoin(debtsCredits, eq(debtStatements.debtId, debtsCredits.id))
    .where(
      and(
        eq(debtsCredits.workspaceId, workspaceId),
        gte(debtStatements.periodEnd, range.startDate),
        lte(debtStatements.periodEnd, range.endDate),
      ),
    );

  return {
    interest: Number(result?.interest ?? 0),
    fees: Number(result?.fees ?? 0),
    total: Number(result?.interest ?? 0) + Number(result?.fees ?? 0),
    statements: Number(result?.statements ?? 0),
  };
}

/**
 * The next payment due for each active debt in a workspace.
 *
 * Prefers the latest statement's due date and actual minimum. Falls back to the
 * debt's `payment_day_of_month` and a forecast minimum, so a debt that has never
 * had a statement recorded still surfaces in the due-date views.
 *
 * Also reports how much has been paid towards that amount, because a due date
 * with no notion of settlement would leave every past-due statement reading as
 * overdue forever — Recurring money occurrences carry the same settlement
 * state for exactly this reason.
 */
export async function listUpcomingDebtPayments(
  workspaceId: string,
  reference: Date = new Date(),
) {
  workspaceIdSchema.parse(workspaceId);

  const debts = await db
    .select({
      id: debtsCredits.id,
      name: debtsCredits.name,
      debtType: debtsCredits.debtType,
      currentBalance: debtsCredits.currentBalance,
      minimumPayment: debtsCredits.minimumPayment,
      minPaymentPercent: debtsCredits.minPaymentPercent,
      minPaymentFloor: debtsCredits.minPaymentFloor,
      paymentDayOfMonth: debtsCredits.paymentDayOfMonth,
    })
    .from(debtsCredits)
    .where(and(eq(debtsCredits.workspaceId, workspaceId), eq(debtsCredits.isActive, true)))
    .orderBy(asc(debtsCredits.name));

  if (debts.length === 0) return [];

  const latestStatements = await db
    .selectDistinctOn([debtStatements.debtId], {
      debtId: debtStatements.debtId,
      periodEnd: debtStatements.periodEnd,
      dueDate: debtStatements.dueDate,
      minimumPayment: debtStatements.minimumPayment,
      closingBalance: debtStatements.closingBalance,
      interestCharged: debtStatements.interestCharged,
      feesCharged: debtStatements.feesCharged,
    })
    .from(debtStatements)
    .innerJoin(debtsCredits, eq(debtStatements.debtId, debtsCredits.id))
    .where(eq(debtsCredits.workspaceId, workspaceId))
    .orderBy(desc(debtStatements.debtId), desc(debtStatements.periodEnd));

  const byDebt = new Map(latestStatements.map((s) => [s.debtId, s]));

  // Each debt counts payments from its own window, but one query covers them
  // all: fetch from the earliest window start and bucket in memory.
  const windowStarts = new Map(
    debts.map((debt) => [
      debt.id,
      getPaymentWindowStart(byDebt.get(debt.id)?.periodEnd ?? null, reference),
    ]),
  );
  const earliestWindow = [...windowStarts.values()].sort()[0];

  const paymentRows = await db
    .select({ debtId: debtPayments.debtId, amount: debtPayments.amount, paidAt: debtPayments.paidAt })
    .from(debtPayments)
    .innerJoin(debtsCredits, eq(debtPayments.debtId, debtsCredits.id))
    .where(
      and(
        eq(debtsCredits.workspaceId, workspaceId),
        gte(debtPayments.paidAt, earliestWindow),
      ),
    );

  const paidByDebt = new Map<string, number>();
  for (const row of paymentRows) {
    const windowStart = windowStarts.get(row.debtId);
    if (!windowStart || row.paidAt < windowStart) continue;
    paidByDebt.set(row.debtId, (paidByDebt.get(row.debtId) ?? 0) + Number(row.amount));
  }

  return debts.map((debt) => {
    const statement = byDebt.get(debt.id);
    const balance = Number(debt.currentBalance);

    // Only revolving debt has a percentage-of-balance minimum. A mortgage's
    // instalment is set by its agreement, and 1% of the balance is not it.
    const forecast = isRevolvingDebt(debt.debtType)
      ? forecastMinimumPayment(
          balance,
          Number(statement?.interestCharged ?? 0),
          Number(statement?.feesCharged ?? 0),
          { percent: num(debt.minPaymentPercent), floor: num(debt.minPaymentFloor) },
        )
      : null;

    const statementMinimum = statement ? num(statement.minimumPayment) : null;
    const configuredMinimum = num(debt.minimumPayment);
    const amount = statementMinimum ?? configuredMinimum ?? forecast;
    const paidTowardsNext = paidByDebt.get(debt.id) ?? 0;

    return {
      id: debt.id,
      name: debt.name,
      debtType: debt.debtType,
      currentBalance: balance,
      dueDate: statement?.dueDate ?? null,
      paymentDayOfMonth: debt.paymentDayOfMonth,
      amount,
      /**
       * True when `amount` is a figure someone stated — off a statement, or
       * typed into the debt. Only the CONC forecast is our own estimate, and
       * only it should be labelled as one.
       */
      amountIsActual: statementMinimum != null || configuredMinimum != null,
      /** Paid since the last statement closed, or this month when there is none. */
      paidTowardsNext,
      /** Nothing further is owed right now, so the due-date panels can drop it. */
      settled: amount != null && paidTowardsNext >= amount,
    };
  });
}
