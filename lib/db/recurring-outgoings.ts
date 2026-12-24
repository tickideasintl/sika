import { and, desc, eq, exists, inArray, isNotNull, notExists, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  clients,
  givingDesignations,
  givingRecipients,
  recurringMoneyAmountChanges,
  recurringMoneyOccurrences,
  recurringMoneySettlements,
  recurringOutgoings,
  transactions,
} from "@/db/schema";
import {
  assertRebillShape,
  expectsRecovery,
  normaliseRebillAmount,
  type RebillMode,
} from "@/lib/rebill";
import { getCurrentUtcDate } from "@/lib/outgoings-date";
import { assertChange } from "@/lib/recurring-money-occurrences";
import {
  isScheduleActiveOnDate,
  resolveEffectiveAmount,
} from "@/lib/recurring-schedule";
import * as clientsService from "./clients";
import * as givingRecipientsService from "./giving-recipients";
import {
  idSchema,
  recurringAmountChangeSchema,
  recurringOutgoingCreateSchema,
  recurringOutgoingUpdateSchema,
  workspaceIdSchema,
} from "./validation";
import { ownerUserId } from "./workspaces";
import { lockWorkspaceLedger, type LedgerReader } from "./ledger-lock";
import { type RebillVatInput, resolveRebillVat } from "./vat";

// ─── Types ───────────────────────────────────────────────────────────────────

type OutgoingFrequency = "monthly";
type RecurringMoneyType = "income" | "expense" | "giving";

export class RecurringMoneyShapeError extends Error {}

export interface CreateInput extends RebillVatInput {
  name: string;
  amount: number;
  type?: RecurringMoneyType;
  dayOfMonth: number;
  frequency?: OutgoingFrequency;
  category?: string | null;
  vendor?: string | null;
  clientId?: string | null;
  givingRecipientId?: string | null;
  givingDesignationId?: string | null;
  rebillMode?: RebillMode;
  rebillAmount?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
}

export interface UpdateInput extends RebillVatInput {
  name?: string;
  amount?: number;
  type?: RecurringMoneyType;
  dayOfMonth?: number;
  frequency?: OutgoingFrequency;
  category?: string | null;
  vendor?: string | null;
  clientId?: string | null;
  givingRecipientId?: string | null;
  givingDesignationId?: string | null;
  rebillMode?: RebillMode;
  rebillAmount?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
  isActive?: boolean;
  /** Also bill payments already made with this VAT choice. Otherwise they keep their own. */
  applyVatToPaid?: boolean;
}

export interface AmountChangeInput {
  amount: number;
  effectiveFrom: string;
  note?: string | null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function genId() {
  return crypto.randomUUID();
}

/** Billing the outgoing to a client counts its payments there, and a project already counts its own. */
async function assertNotPaidFromProject(executor: LedgerReader, workspaceId: string, id: string) {
  const [payment] = await executor
    .select({ id: transactions.id })
    .from(recurringMoneySettlements)
    .innerJoin(recurringMoneyOccurrences, eq(recurringMoneyOccurrences.id, recurringMoneySettlements.occurrenceId))
    .innerJoin(transactions, eq(transactions.id, recurringMoneySettlements.transactionId))
    .where(and(
      eq(recurringMoneyOccurrences.workspaceId, workspaceId),
      eq(recurringMoneyOccurrences.recurringMoneyId, id),
      isNotNull(transactions.projectId),
    ))
    .limit(1);
  if (payment) {
    throw new RecurringMoneyShapeError(
      "A payment for this outgoing is on a project. Take it off the project before billing the outgoing to a client",
    );
  }
}

async function assertRecurringMoneyShape(
  workspaceId: string,
  input: {
    type: RecurringMoneyType;
    clientId: string | null;
    givingRecipientId: string | null;
    givingDesignationId: string | null;
    rebillMode: RebillMode;
    rebillAmount: number | null;
  },
  executor: LedgerReader = db,
) {
  if (input.type !== "expense" && (input.rebillMode !== "none" || input.rebillAmount !== null)) {
    throw new RecurringMoneyShapeError("Only recurring expenses can use client recovery terms");
  }
  if (input.type !== "expense" && input.clientId) {
    throw new RecurringMoneyShapeError("Clients can only be assigned to recurring expenses");
  }
  if (input.type !== "giving" && (input.givingRecipientId || input.givingDesignationId)) {
    throw new RecurringMoneyShapeError(
      "Giving attribution can only be assigned to recurring giving",
    );
  }
  if (input.givingDesignationId && !input.givingRecipientId) {
    throw new RecurringMoneyShapeError("A giving fund requires a recipient");
  }
  if (input.clientId) {
    await clientsService.assertInWorkspace(workspaceId, input.clientId, executor);
  }
  if (input.givingRecipientId) {
    await givingRecipientsService.assertRecipientInWorkspace(
      workspaceId,
      input.givingRecipientId,
      executor,
    );
    if (input.givingDesignationId) {
      await givingRecipientsService.assertDesignationInWorkspace(
        workspaceId,
        input.givingDesignationId,
        input.givingRecipientId,
        executor,
      );
    }
  }
}

// ─── Service functions ───────────────────────────────────────────────────────

/**
 * List all recurring outgoings for a user, optionally only active ones.
 *
 * Left-joins the client so a row can say who it is carried for without the
 * caller making a second round trip per row.
 */
export async function list(
  workspaceId: string,
  isActive?: boolean,
  type?: RecurringMoneyType,
) {
  workspaceIdSchema.parse(workspaceId);
  const conditions = [eq(recurringOutgoings.workspaceId, workspaceId)];
  if (isActive !== undefined) conditions.push(eq(recurringOutgoings.isActive, isActive));
  if (type !== undefined) conditions.push(eq(recurringOutgoings.type, type));

  return db
    .select({
      id: recurringOutgoings.id,
      name: recurringOutgoings.name,
      amount: recurringOutgoings.amount,
      type: recurringOutgoings.type,
      dayOfMonth: recurringOutgoings.dayOfMonth,
      frequency: recurringOutgoings.frequency,
      category: recurringOutgoings.category,
      vendor: recurringOutgoings.vendor,
      clientId: recurringOutgoings.clientId,
      clientName: clients.name,
      givingRecipientId: recurringOutgoings.givingRecipientId,
      givingRecipientName: givingRecipients.name,
      givingDesignationId: recurringOutgoings.givingDesignationId,
      givingDesignationName: givingDesignations.name,
      rebillMode: recurringOutgoings.rebillMode,
      rebillAmount: recurringOutgoings.rebillAmount,
      rebillVatMode: recurringOutgoings.rebillVatMode,
      rebillVatRateBasisPoints: recurringOutgoings.rebillVatRateBasisPoints,
      startDate: recurringOutgoings.startDate,
      endDate: recurringOutgoings.endDate,
      notes: recurringOutgoings.notes,
      isActive: recurringOutgoings.isActive,
      createdAt: recurringOutgoings.createdAt,
      updatedAt: recurringOutgoings.updatedAt,
    })
    .from(recurringOutgoings)
    .leftJoin(clients, eq(recurringOutgoings.clientId, clients.id))
    .leftJoin(givingRecipients, eq(recurringOutgoings.givingRecipientId, givingRecipients.id))
    .leftJoin(givingDesignations, eq(recurringOutgoings.givingDesignationId, givingDesignations.id))
    .where(and(...conditions))
    .orderBy(recurringOutgoings.dayOfMonth);
}

/**
 * Monthly commitment, split by who ultimately pays for it.
 *
 * `overhead` is what the workspace carries itself; `passThrough` is what it
 * fronts for someone else. `total` remains their sum, because the ledger never
 * nets a recovered cost away — see `lib/rebill.ts`.
 */
export async function getMonthlyTotal(
  workspaceId: string,
  asOfDate: string = getCurrentUtcDate(),
) {
  workspaceIdSchema.parse(workspaceId);

  const rows = await db
    .select({
      id: recurringOutgoings.id,
      amount: recurringOutgoings.amount,
      rebillMode: recurringOutgoings.rebillMode,
      startDate: recurringOutgoings.startDate,
      endDate: recurringOutgoings.endDate,
      isActive: recurringOutgoings.isActive,
    })
    .from(recurringOutgoings)
    .where(
      and(
        eq(recurringOutgoings.workspaceId, workspaceId),
        eq(recurringOutgoings.type, "expense"),
        eq(recurringOutgoings.isActive, true),
        eq(recurringOutgoings.frequency, "monthly"),
      ),
    );

  const activeRows = rows.filter((row) => isScheduleActiveOnDate(row, asOfDate));
  const changesBySchedule = await loadAmountChangesBySchedule(
    workspaceId,
    activeRows.map((row) => row.id),
  );

  let total = 0;
  let overhead = 0;
  let passThrough = 0;
  for (const row of activeRows) {
    const effective = resolveEffectiveAmount(
      Number(row.amount),
      changesBySchedule.get(row.id) ?? [],
      asOfDate,
    );
    total += effective;
    if (row.rebillMode === "none") overhead += effective;
    else passThrough += effective;
  }

  return {
    total: Math.round(total * 100) / 100,
    count: activeRows.length,
    overhead: Math.round(overhead * 100) / 100,
    passThrough: Math.round(passThrough * 100) / 100,
  };
}

/** The outgoing a payment settles, or null. */
export async function findForPayment(workspaceId: string, transactionId: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(transactionId);
  const [row] = await db
    .select({ id: recurringOutgoings.id, name: recurringOutgoings.name })
    .from(recurringMoneySettlements)
    .innerJoin(recurringMoneyOccurrences, eq(recurringMoneyOccurrences.id, recurringMoneySettlements.occurrenceId))
    .innerJoin(recurringOutgoings, eq(recurringOutgoings.id, recurringMoneyOccurrences.recurringMoneyId))
    .where(and(
      eq(recurringMoneySettlements.workspaceId, workspaceId),
      eq(recurringMoneySettlements.transactionId, transactionId),
    ))
    .limit(1);
  return row ?? null;
}

/** What settles an occurrence. One with any payment has been billed. */
const settlementsOf = (executor: LedgerReader) =>
  executor
    .select({ id: recurringMoneySettlements.id })
    .from(recurringMoneySettlements)
    .where(eq(recurringMoneySettlements.occurrenceId, recurringMoneyOccurrences.id));

/** The VAT choices on months already paid, by outgoing, so a form can say what a new choice leaves alone. */
export async function listPaidVat(workspaceId: string) {
  workspaceIdSchema.parse(workspaceId);
  const rows = await db
    .select({
      recurringMoneyId: recurringMoneyOccurrences.recurringMoneyId,
      vatMode: recurringMoneyOccurrences.rebillVatMode,
      vatRateBasisPoints: recurringMoneyOccurrences.rebillVatRateBasisPoints,
      count: sql<number>`count(*)::int`,
    })
    .from(recurringMoneyOccurrences)
    .where(and(
      eq(recurringMoneyOccurrences.workspaceId, workspaceId),
      eq(recurringMoneyOccurrences.type, "expense"),
      exists(settlementsOf(db)),
    ))
    .groupBy(
      recurringMoneyOccurrences.recurringMoneyId,
      recurringMoneyOccurrences.rebillVatMode,
      recurringMoneyOccurrences.rebillVatRateBasisPoints,
    );
  return Map.groupBy(rows, (row) => row.recurringMoneyId);
}

export async function loadAmountChangesBySchedule(
  workspaceId: string,
  recurringMoneyIds: string[],
) {
  const grouped = new Map<
    string,
    Array<{ id: string; amount: number; effectiveFrom: string; note: string | null; createdAt: Date }>
  >();
  if (recurringMoneyIds.length === 0) return grouped;

  const rows = await db
    .select()
    .from(recurringMoneyAmountChanges)
    .where(
      and(
        eq(recurringMoneyAmountChanges.workspaceId, workspaceId),
        inArray(recurringMoneyAmountChanges.recurringMoneyId, recurringMoneyIds),
      ),
    )
    .orderBy(desc(recurringMoneyAmountChanges.effectiveFrom));

  for (const row of rows) {
    const item = {
      id: row.id,
      amount: Number(row.amount),
      effectiveFrom: row.effectiveFrom,
      note: row.note,
      createdAt: row.createdAt,
    };
    const existing = grouped.get(row.recurringMoneyId);
    if (existing) existing.push(item);
    else grouped.set(row.recurringMoneyId, [item]);
  }
  return grouped;
}

/** List effective-dated amount changes for one schedule or the entire workspace. */
export async function listAmountChanges(
  workspaceId: string,
  recurringMoneyId?: string,
) {
  workspaceIdSchema.parse(workspaceId);
  if (recurringMoneyId !== undefined) idSchema.parse(recurringMoneyId);

  const conditions = [eq(recurringMoneyAmountChanges.workspaceId, workspaceId)];
  if (recurringMoneyId !== undefined) {
    conditions.push(eq(recurringMoneyAmountChanges.recurringMoneyId, recurringMoneyId));
  }

  const rows = await db
    .select()
    .from(recurringMoneyAmountChanges)
    .where(and(...conditions))
    .orderBy(desc(recurringMoneyAmountChanges.effectiveFrom));

  return rows.map((row) => ({
    id: row.id,
    recurringMoneyId: row.recurringMoneyId,
    amount: Number(row.amount),
    effectiveFrom: row.effectiveFrom,
    note: row.note,
    createdAt: row.createdAt,
  }));
}

/** Record or schedule an effective-dated amount change for a recurring item. */
export async function recordAmountChange(
  workspaceId: string,
  recurringMoneyId: string,
  input: AmountChangeInput,
  asOfDate: string = getCurrentUtcDate(),
) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(recurringMoneyId);
  const parsed = recurringAmountChangeSchema.parse(input);
  const userId = await ownerUserId(workspaceId);

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(recurringOutgoings)
      .where(
        and(
          eq(recurringOutgoings.id, recurringMoneyId),
          eq(recurringOutgoings.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("update");

    if (!existing) throw new Error("Recurring outgoing not found or unauthorized");

    const [change] = await tx
      .insert(recurringMoneyAmountChanges)
      .values({
        id: genId(),
        userId,
        workspaceId,
        recurringMoneyId,
        amount: String(parsed.amount),
        effectiveFrom: parsed.effectiveFrom,
        note: parsed.note ?? null,
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          recurringMoneyAmountChanges.recurringMoneyId,
          recurringMoneyAmountChanges.effectiveFrom,
        ],
        set: {
          amount: String(parsed.amount),
          note: parsed.note ?? null,
        },
      })
      .returning();

    const allRows = await tx
      .select()
      .from(recurringMoneyAmountChanges)
      .where(
        and(
          eq(recurringMoneyAmountChanges.workspaceId, workspaceId),
          eq(recurringMoneyAmountChanges.recurringMoneyId, recurringMoneyId),
        ),
      )
      .orderBy(desc(recurringMoneyAmountChanges.effectiveFrom));

    const amountChanges = allRows.map((row) => ({
      id: row.id,
      recurringMoneyId: row.recurringMoneyId,
      amount: Number(row.amount),
      effectiveFrom: row.effectiveFrom,
      note: row.note,
      createdAt: row.createdAt,
    }));

    // Keep recurring_outgoings.amount as the original base rate; callers resolve
    // effective-dated amounts via resolveEffectiveAmount so deleting a change or
    // projecting dates before effectiveFrom always falls back cleanly.
    const effectiveAmount = resolveEffectiveAmount(
      Number(existing.amount),
      amountChanges,
      asOfDate,
    );

    return {
      change: {
        id: change.id,
        recurringMoneyId: change.recurringMoneyId,
        amount: Number(change.amount),
        effectiveFrom: change.effectiveFrom,
        note: change.note,
        createdAt: change.createdAt,
      },
      amountChanges,
      effectiveAmount,
    };
  });
}

/** Delete an amount change entry and re-sync the schedule's current effective amount. */
export async function deleteAmountChange(
  workspaceId: string,
  recurringMoneyId: string,
  changeId: string,
  asOfDate: string = getCurrentUtcDate(),
) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(recurringMoneyId);
  idSchema.parse(changeId);

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(recurringOutgoings)
      .where(
        and(
          eq(recurringOutgoings.id, recurringMoneyId),
          eq(recurringOutgoings.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("update");

    if (!existing) throw new Error("Recurring outgoing not found or unauthorized");

    const [deleted] = await tx
      .delete(recurringMoneyAmountChanges)
      .where(
        and(
          eq(recurringMoneyAmountChanges.id, changeId),
          eq(recurringMoneyAmountChanges.recurringMoneyId, recurringMoneyId),
          eq(recurringMoneyAmountChanges.workspaceId, workspaceId),
        ),
      )
      .returning();

    if (!deleted) throw new Error("Amount change not found or unauthorized");

    const remainingRows = await tx
      .select()
      .from(recurringMoneyAmountChanges)
      .where(
        and(
          eq(recurringMoneyAmountChanges.workspaceId, workspaceId),
          eq(recurringMoneyAmountChanges.recurringMoneyId, recurringMoneyId),
        ),
      )
      .orderBy(desc(recurringMoneyAmountChanges.effectiveFrom));

    const amountChanges = remainingRows.map((row) => ({
      id: row.id,
      recurringMoneyId: row.recurringMoneyId,
      amount: Number(row.amount),
      effectiveFrom: row.effectiveFrom,
      note: row.note,
      createdAt: row.createdAt,
    }));

    const effectiveAmount = resolveEffectiveAmount(
      Number(existing.amount),
      amountChanges,
      asOfDate,
    );

    return { amountChanges, effectiveAmount };
  });
}

/** Create a new recurring outgoing. */
export async function create(workspaceId: string, input: CreateInput) {
  workspaceIdSchema.parse(workspaceId);
  recurringOutgoingCreateSchema.parse(input);
  const userId = await ownerUserId(workspaceId);
  const id = genId();
  const now = new Date();

  const rebillMode = input.rebillMode ?? "none";
  const clientId = input.clientId ?? null;
  const type = input.type ?? "expense";
  const givingRecipientId = input.givingRecipientId ?? null;
  const givingDesignationId = input.givingDesignationId ?? null;
  const rebillAmount = normaliseRebillAmount(rebillMode, input.rebillAmount);
  assertRebillShape({ rebillMode, clientId, rebillAmount });
  await assertRecurringMoneyShape(workspaceId, {
    type,
    clientId,
    givingRecipientId,
    givingDesignationId,
    rebillMode,
    rebillAmount,
  });

  return db.transaction(async (tx) => {
    if (input.rebillVatMode != null) await lockWorkspaceLedger(tx, workspaceId);
    const vat = await resolveRebillVat(tx, workspaceId, rebillMode, input);
    const [row] = await tx
      .insert(recurringOutgoings)
      .values({
        id,
        userId,
        workspaceId,
        name: input.name,
        amount: String(input.amount),
        type,
        dayOfMonth: input.dayOfMonth,
        frequency: input.frequency ?? "monthly",
        category: input.category ?? null,
        vendor: input.vendor ?? null,
        clientId,
        givingRecipientId,
        givingDesignationId,
        rebillMode,
        rebillAmount: rebillAmount === null ? null : String(rebillAmount),
        ...vat,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        notes: input.notes ?? null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row;
  });
}

/** Partial update. Throws if not found / unauthorized. */
export async function update(
  workspaceId: string,
  id: string,
  input: UpdateInput,
  expectedType?: RecurringMoneyType,
) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  recurringOutgoingUpdateSchema.parse(input);

  const ownership = [
    eq(recurringOutgoings.id, id),
    eq(recurringOutgoings.workspaceId, workspaceId),
  ];
  if (expectedType) ownership.push(eq(recurringOutgoings.type, expectedType));

  return db.transaction(async (tx) => {
    // A payment can join a project while its outgoing is being billed to a
    // client. Both wait for the ledger, so whichever is second sees the first.
    const touchesVat = input.rebillVatMode !== undefined || input.rebillVatRateBasisPoints !== undefined;
    if (input.clientId !== undefined || input.rebillMode !== undefined || touchesVat) {
      await lockWorkspaceLedger(tx, workspaceId);
    }
    // Occurrence materialisation takes the same row lock, so a schedule edit
    // cannot race the snapshot that deliberate settlement records.
    const [existing] = await tx
      .select()
      .from(recurringOutgoings)
      .where(and(...ownership))
      .limit(1)
      .for("update");

    if (!existing) throw new Error("Recurring outgoing not found or unauthorized");
    // The interdependent fields are validated as the row will end up rather
    // than independently as the patch arrived.
    const rebillMode = input.rebillMode ?? (existing.rebillMode as RebillMode);
    const clientId = input.clientId !== undefined ? input.clientId : existing.clientId;
    const type = input.type ?? existing.type;
    const givingRecipientId =
      input.givingRecipientId !== undefined
        ? input.givingRecipientId
        : existing.givingRecipientId;
    const givingDesignationId =
      input.givingDesignationId !== undefined
        ? input.givingDesignationId
        : existing.givingDesignationId;
    const patchedAmount =
      input.rebillAmount !== undefined
        ? input.rebillAmount
        : existing.rebillAmount === null
          ? null
          : Number(existing.rebillAmount);
    const rebillAmount = normaliseRebillAmount(rebillMode, patchedAmount);
    assertRebillShape({ rebillMode, clientId, rebillAmount });
    const startDate = input.startDate !== undefined ? input.startDate : existing.startDate;
    const endDate = input.endDate !== undefined ? input.endDate : existing.endDate;
    if (startDate && endDate && startDate > endDate) {
      throw new RecurringMoneyShapeError("End date must be on or after start date");
    }
    if (!existing.workspaceId) {
      throw new Error("This recurring item has no workspace, so it cannot be updated");
    }
    await assertRecurringMoneyShape(existing.workspaceId, {
      type,
      clientId,
      givingRecipientId,
      givingDesignationId,
      rebillMode,
      rebillAmount,
    }, tx);
    const vat = await resolveRebillVat(tx, workspaceId, rebillMode, input, existing);

    const touchesRebill =
      input.rebillMode !== undefined ||
      input.clientId !== undefined ||
      input.rebillAmount !== undefined ||
      touchesVat;
    const rebillModeOrClientChanged =
      rebillMode !== (existing.rebillMode as RebillMode) ||
      clientId !== existing.clientId;

    const [row] = await tx
      .update(recurringOutgoings)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.amount !== undefined && { amount: String(input.amount) }),
        ...(input.type !== undefined && { type: input.type }),
        ...(input.dayOfMonth !== undefined && { dayOfMonth: input.dayOfMonth }),
        ...(input.frequency !== undefined && { frequency: input.frequency }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.vendor !== undefined && { vendor: input.vendor }),
        ...(touchesRebill && {
          clientId,
          rebillMode,
          rebillAmount: rebillAmount === null ? null : String(rebillAmount),
          ...vat,
        }),
        ...(input.givingRecipientId !== undefined && { givingRecipientId }),
        ...(input.givingDesignationId !== undefined && { givingDesignationId }),
        ...(input.startDate !== undefined && { startDate: input.startDate }),
        ...(input.endDate !== undefined && { endDate: input.endDate }),
        ...(input.notes !== undefined && { notes: input.notes }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        updatedAt: new Date(),
      })
      .where(and(...ownership))
      .returning();

    // Backfill recorded occurrences when rebill mode or client attribution
    // changes, while leaving historical fixed-price snapshots untouched when
    // only rebillAmount changes on an existing fixed schedule. A month already
    // paid keeps its own VAT choice, as far as the new terms allow one.
    const ofThisSchedule = and(
      eq(recurringMoneyOccurrences.workspaceId, workspaceId),
      eq(recurringMoneyOccurrences.recurringMoneyId, id),
    );
    if (rebillModeOrClientChanged) {
      if (clientId) await assertNotPaidFromProject(tx, workspaceId, id);
      await tx
        .update(recurringMoneyOccurrences)
        .set({
          clientId,
          rebillMode,
          rebillAmount: rebillAmount === null ? null : String(rebillAmount),
          ...(!expectsRecovery(rebillMode) && { rebillVatMode: null, rebillVatRateBasisPoints: null }),
          ...(rebillMode === "at_cost" && {
            rebillVatMode: sql`case when ${recurringMoneyOccurrences.rebillVatMode} = 'included' then 'plus' else ${recurringMoneyOccurrences.rebillVatMode} end`,
          }),
          updatedAt: new Date(),
        })
        .where(ofThisSchedule);
    }
    // The VAT choice reaches what a client was already billed only when asked to.
    if (touchesRebill) {
      await tx
        .update(recurringMoneyOccurrences)
        .set({ ...vat, updatedAt: new Date() })
        .where(and(ofThisSchedule, input.applyVatToPaid ? undefined : notExists(settlementsOf(tx))));
    }

    return row;
  });
}

/** Delete a recurring outgoing. Throws if not found / unauthorized. */
export async function remove(
  workspaceId: string,
  id: string,
  expectedType?: RecurringMoneyType,
) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);

  const ownership = [
    eq(recurringOutgoings.id, id),
    eq(recurringOutgoings.workspaceId, workspaceId),
  ];
  if (expectedType) ownership.push(eq(recurringOutgoings.type, expectedType));
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: recurringOutgoings.id })
      .from(recurringOutgoings)
      .where(and(...ownership))
      .limit(1)
      .for("update");

    if (!existing) throw new Error("Recurring outgoing not found or unauthorized");

    await assertChange(workspaceId, {
      kind: "schedule-deletion",
      recurringMoneyId: id,
    }, tx);
    await tx.delete(recurringOutgoings).where(and(...ownership));
  });
}
