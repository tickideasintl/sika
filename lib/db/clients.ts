import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  clients,
  recurringMoneySettlements,
  recurringMoneyOccurrences,
  recurringOutgoings,
  transactionRules,
  transactions,
} from "@/db/schema";
import {
  rollUpClient,
  type ClientRollup,
  type FrontedPayment,
  type RebillMode,
} from "@/lib/rebill";
import { getCurrentUtcDate } from "@/lib/outgoings-date";
import { isScheduleActiveOnDate, resolveEffectiveAmount } from "@/lib/recurring-schedule";
import { loadAmountChangesBySchedule } from "./recurring-outgoings";
import {
  clientCreateSchema,
  clientUpdateSchema,
  idSchema,
  workspaceIdSchema,
} from "./validation";
import type { LedgerReader } from "./ledger-lock";
import { ownerUserId } from "./workspaces";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CreateInput {
  name: string;
  contactEmail?: string | null;
  notes?: string | null;
}

export interface UpdateInput {
  name?: string;
  contactEmail?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

/** A client plus everything the list and detail views need to show. */
export interface ClientWithRollup extends ClientRollup {
  id: string;
  name: string;
  contactEmail: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Active recurring costs carried for this client. */
  serviceCount: number;
  /** What those cost per month, at the current schedule. */
  monthlyFronted: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function genId() {
  return crypto.randomUUID();
}

// ─── Service functions ───────────────────────────────────────────────────────

/** List clients in a workspace, optionally only active ones. */
export async function list(workspaceId: string, isActive?: boolean) {
  workspaceIdSchema.parse(workspaceId);

  const conditions = [eq(clients.workspaceId, workspaceId)];
  if (isActive !== undefined) conditions.push(eq(clients.isActive, isActive));

  return db
    .select()
    .from(clients)
    .where(and(...conditions))
    .orderBy(clients.name);
}

/** Fetch a single client (null if not found or wrong workspace). */
export async function getById(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const [row] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)))
    .limit(1);
  return row ?? null;
}

/**
 * Every client in the workspace with its recovery position.
 *
 * Four queries rather than one join: a client can have costs, tagged expenses
 * and tagged income independently, and joining all three at once multiplies the
 * rows against each other. The rollup is assembled in memory instead, which is
 * also where the arithmetic is unit-tested (`lib/rebill.ts`).
 */
export async function listWithRollups(
  workspaceId: string,
  isActive?: boolean,
): Promise<ClientWithRollup[]> {
  const rows = await list(workspaceId, isActive);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);

  const [paymentRows, serviceRows, transactionRows, allSettlementRows] = await Promise.all([
    // Costs actually paid on a client's behalf (Recurring money settled by Transactions).
    db
      .select({
        occurrenceId: recurringMoneyOccurrences.id,
        clientId: recurringMoneyOccurrences.clientId,
        amountPaid: transactions.amount,
        rebillMode: recurringMoneyOccurrences.rebillMode,
        rebillAmount: recurringMoneyOccurrences.rebillAmount,
        transactionId: transactions.id,
      })
      .from(recurringMoneySettlements)
      .innerJoin(
        recurringMoneyOccurrences,
        eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id),
      )
      .innerJoin(transactions, eq(recurringMoneySettlements.transactionId, transactions.id))
      .where(
        and(
          eq(recurringMoneyOccurrences.workspaceId, workspaceId),
          inArray(recurringMoneyOccurrences.clientId, ids),
        ),
      ),
    // The standing commitment, for "what this client costs me per month".
    //
    // The count covers every cycle, but only monthly rows are summed into a
    // monthly figure — the same guard `getMonthlyTotal` applies. Without it a
    // yearly renewal would be reported as if it were charged every month.
    db
      .select({
        id: recurringOutgoings.id,
        clientId: recurringOutgoings.clientId,
        amount: recurringOutgoings.amount,
        frequency: recurringOutgoings.frequency,
        isActive: recurringOutgoings.isActive,
        startDate: recurringOutgoings.startDate,
        endDate: recurringOutgoings.endDate,
      })
      .from(recurringOutgoings)
      .where(
        and(
          eq(recurringOutgoings.workspaceId, workspaceId),
          eq(recurringOutgoings.isActive, true),
          inArray(recurringOutgoings.clientId, ids),
        ),
      ),
    // One-off money tagged straight to a client.
    db
      .select({
        id: transactions.id,
        clientId: transactions.clientId,
        type: transactions.type,
        amount: transactions.amount,
      })
      .from(transactions)
      .where(and(eq(transactions.workspaceId, workspaceId), inArray(transactions.clientId, ids))),
    // Every transaction that settles any recurring occurrence in this workspace,
    // including occurrences detached to "My own cost", so they are governed by
    // their occurrence's rebill snapshot instead of being counted as standalone
    // tagged expenses.
    db
      .select({ transactionId: recurringMoneySettlements.transactionId })
      .from(recurringMoneySettlements)
      .where(eq(recurringMoneySettlements.workspaceId, workspaceId)),
  ]);

  // Group settlements by occurrence so a split-settled bill counts its fixed
  // rebill charge once per occurrence instead of once per settlement row.
  const paymentsByOccurrence = new Map<string, { clientId: string; payment: FrontedPayment }>();
  for (const row of paymentRows) {
    if (!row.clientId) continue;
    const existing = paymentsByOccurrence.get(row.occurrenceId);
    if (existing) {
      existing.payment.amountPaid += Number(row.amountPaid);
    } else {
      paymentsByOccurrence.set(row.occurrenceId, {
        clientId: row.clientId,
        payment: {
          amountPaid: Number(row.amountPaid),
          rebillMode: row.rebillMode as RebillMode,
          rebillAmount: row.rebillAmount === null ? null : Number(row.rebillAmount),
        },
      });
    }
  }

  const payments = new Map<string, FrontedPayment[]>();
  for (const { clientId, payment } of paymentsByOccurrence.values()) {
    const list = payments.get(clientId) ?? [];
    list.push(payment);
    payments.set(clientId, list);
  }

  const settledTransactionIds = new Set(allSettlementRows.map((row) => row.transactionId));

  const taggedExpenses = new Map<string, number[]>();
  const taggedIncome = new Map<string, number[]>();
  for (const row of transactionRows) {
    if (!row.clientId) continue;
    // Only skip settled expense transactions: recurring income schedules cannot
    // carry a clientId, so income tagged to a client must always count toward
    // Received even when it settles a recurring income occurrence.
    if (row.type === "expense" && settledTransactionIds.has(row.id)) continue;
    // `giving` is not a client relationship; it is deliberately ignored rather
    // than folded into either side.
    const target =
      row.type === "income" ? taggedIncome : row.type === "expense" ? taggedExpenses : null;
    if (!target) continue;
    const list = target.get(row.clientId) ?? [];
    list.push(Number(row.amount));
    target.set(row.clientId, list);
  }

  const today = getCurrentUtcDate();
  const activeServiceRows = serviceRows.filter(
    (row): row is typeof row & { clientId: string } =>
      row.clientId !== null &&
      isScheduleActiveOnDate(
        { isActive: row.isActive, startDate: row.startDate, endDate: row.endDate },
        today,
      ),
  );
  const amountChangesBySchedule = await loadAmountChangesBySchedule(
    workspaceId,
    activeServiceRows.map((row) => row.id),
  );
  const services = new Map<string, { count: number; monthly: number }>();
  for (const row of activeServiceRows) {
    const entry = services.get(row.clientId) ?? { count: 0, monthly: 0 };
    entry.count += 1;
    if (row.frequency === "monthly") {
      const effectiveAmount = resolveEffectiveAmount(
        Number(row.amount),
        amountChangesBySchedule.get(row.id) ?? [],
        today,
      );
      entry.monthly += effectiveAmount;
    }
    services.set(row.clientId, entry);
  }

  return rows.map((row) => {
    const service = services.get(row.id);
    return {
      id: row.id,
      name: row.name,
      contactEmail: row.contactEmail,
      notes: row.notes,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      serviceCount: service?.count ?? 0,
      monthlyFronted: service?.monthly ?? 0,
      ...rollUpClient({
        payments: payments.get(row.id) ?? [],
        taggedExpenses: taggedExpenses.get(row.id) ?? [],
        taggedIncome: taggedIncome.get(row.id) ?? [],
      }),
    };
  });
}

/** One client with its recovery position. Throws if not found / unauthorized. */
export async function getWithRollup(
  workspaceId: string,
  id: string,
): Promise<ClientWithRollup> {
  idSchema.parse(id);
  const all = await listWithRollups(workspaceId);
  const found = all.find((row) => row.id === id);
  if (!found) throw new Error("Client not found or unauthorized");
  return found;
}

/** Create a new client. */
export async function create(workspaceId: string, input: CreateInput) {
  workspaceIdSchema.parse(workspaceId);
  const valid = clientCreateSchema.parse(input);
  const userId = await ownerUserId(workspaceId);
  const now = new Date();

  const [row] = await db
    .insert(clients)
    .values({
      id: genId(),
      userId,
      workspaceId,
      name: valid.name,
      contactEmail: valid.contactEmail ?? null,
      notes: valid.notes ?? null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row;
}

/** Partial update. Throws if not found / unauthorized. */
export async function update(workspaceId: string, id: string, input: UpdateInput) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const valid = clientUpdateSchema.parse(input);

  const existing = await getById(workspaceId, id);
  if (!existing) throw new Error("Client not found or unauthorized");

  const [row] = await db
    .update(clients)
    .set({
      ...(valid.name !== undefined && { name: valid.name }),
      ...(valid.contactEmail !== undefined && { contactEmail: valid.contactEmail ?? null }),
      ...(valid.notes !== undefined && { notes: valid.notes ?? null }),
      ...(valid.isActive !== undefined && { isActive: valid.isActive }),
      updatedAt: new Date(),
    })
    .where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)))
    .returning();
  return row;
}

/**
 * Delete a client, leaving their money in the ledger.
 *
 * The foreign keys are ON DELETE SET NULL, so costs and transactions survive
 * and only lose the attribution. But `chk_recurring_outgoings_rebill_client`
 * forbids a rebill mode without a client, and the FK would strand exactly that
 * combination — so the modes are reset to `none` first, in the same
 * transaction. Deleting without this step fails on the check constraint.
 */
export async function remove(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);

  const existing = await getById(workspaceId, id);
  if (!existing) throw new Error("Client not found or unauthorized");

  await db.transaction(async (tx) => {
    // A client-only import rule has no remaining action once its client is
    // deleted. Disable it before the FK clears the attribution.
    await tx
      .update(transactionRules)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(transactionRules.workspaceId, workspaceId),
          eq(transactionRules.clientId, id),
          sql`${transactionRules.category} is null`,
          sql`jsonb_array_length(${transactionRules.tags}) = 0`,
          eq(transactionRules.markReviewed, false),
        ),
      );

    await tx
      .update(recurringOutgoings)
      .set({ rebillMode: "none", rebillAmount: null, updatedAt: new Date() })
      .where(
        and(eq(recurringOutgoings.workspaceId, workspaceId), eq(recurringOutgoings.clientId, id)),
      );

    await tx.delete(clients).where(and(eq(clients.id, id), eq(clients.workspaceId, workspaceId)));
  });
}

/**
 * Confirm a client belongs to this workspace.
 *
 * Used wherever a client id arrives from a request body, so a valid id from
 * another workspace cannot be attached to this one's money.
 */
export async function assertInWorkspace(
  workspaceId: string,
  clientId: string,
  executor: LedgerReader = db,
): Promise<void> {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(clientId);
  const [row] = await executor
    .select({ id: clients.id })
    .from(clients)
    .where(
      and(
        eq(clients.id, clientId),
        eq(clients.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  if (!row) throw new Error("Client not found or unauthorized");
}
