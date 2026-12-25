import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, not, notExists, or, sql } from "drizzle-orm";
import { fromMinorUnits } from "@sika/core/money";
import { db } from "@/db/client";
import {
  clients,
  invoicePayments,
  invoices,
  projectCosts,
  projectProducts,
  projects,
  recurringMoneyOccurrences,
  recurringMoneySettlements,
  transactions,
  workspaces,
} from "@/db/schema";
import { ProjectError, projectProfit } from "@/lib/project-profit";
import type {
  ApiAttachablePayment,
  ApiProject,
  ApiProjectDefaults,
  ApiProjectSummary,
  ProjectCostGroup,
} from "@/types";
import * as clientsService from "./clients";
import { lockWorkspaceLedger, type LedgerReader, type LedgerTransaction } from "./ledger-lock";
import { countsOnProject, hasOwnPart, partReader, type PartReader } from "./payment-parts";
import {
  attachablePaymentsSchema,
  idSchema,
  projectCostFinalSchema,
  projectCostSchema,
  projectCreateSchema,
  projectProductSchema,
  projectUpdateSchema,
  samePaymentSchema,
  workspaceIdSchema,
} from "./validation";
import { ownerUserId } from "./workspaces";

const ATTACHABLE_LIMIT = 50;

const amount = (value: string) => Number(value);
const optionalAmount = (value: string | null) => (value == null ? null : Number(value));
const stored = (value: number | null | undefined) => (value == null ? null : String(value));

// ─── Reading ─────────────────────────────────────────────────────────────────

async function load(executor: LedgerReader, workspaceId: string, projectId?: string): Promise<ApiProject[]> {
  const rows = await executor
    .select({ project: projects, clientName: clients.name })
    .from(projects)
    .leftJoin(clients, eq(clients.id, projects.clientId))
    .where(and(eq(projects.workspaceId, workspaceId), projectId ? eq(projects.id, projectId) : undefined))
    .orderBy(desc(projects.createdAt), desc(projects.id));
  if (rows.length === 0) return [];

  const products = await executor
    .select()
    .from(projectProducts)
    .where(and(
      eq(projectProducts.workspaceId, workspaceId),
      projectId ? eq(projectProducts.projectId, projectId) : undefined,
    ))
    .orderBy(asc(projectProducts.sortOrder), asc(projectProducts.createdAt), asc(projectProducts.id));
  const costs = await executor
    .select()
    .from(projectCosts)
    .where(and(
      eq(projectCosts.workspaceId, workspaceId),
      projectId ? eq(projectCosts.projectId, projectId) : undefined,
    ))
    .orderBy(asc(projectCosts.sortOrder), asc(projectCosts.createdAt), asc(projectCosts.id));
  const payments = await executor
    .select()
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), countsOnProject({ projectId })))
    .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id));
  const partsOf = await partReader(executor, workspaceId);

  const productsOf = Map.groupBy(products, (row) => row.projectId);
  const costsOf = Map.groupBy(costs, (row) => row.projectId);
  const paymentsOf = Map.groupBy(
    payments.flatMap((row) => partsOf(row).map((part) => ({ row, part }))),
    ({ part }) => part.place.projectId,
  );
  return rows.map(({ project, clientName }) => ({
    id: project.id,
    name: project.name,
    client_id: project.clientId,
    client_name: clientName,
    status: project.status,
    notes: project.notes,
    products: (productsOf.get(project.id) ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      quantity: row.quantity,
      unit_price: optionalAmount(row.unitPrice),
      vat_mode: row.vatMode,
      vat_rate_basis_points: row.vatRateBasisPoints,
    })),
    costs: (costsOf.get(project.id) ?? []).map((row) => ({
      id: row.id,
      group: row.costGroup,
      name: row.name,
      planned_amount: amount(row.plannedAmount),
      product_id: row.productId,
      planned_currency: row.plannedCurrency,
      planned_rate: optionalAmount(row.plannedRate),
      vat_mode: row.vatMode,
      vat_rate_basis_points: row.vatRateBasisPoints,
      planned_vat_amount: optionalAmount(row.plannedVatAmount),
      share_basis_points: row.shareBasisPoints,
      is_final: row.isFinal,
    })),
    payments: (paymentsOf.get(project.id) ?? []).map(({ row, part }) => ({
      id: row.id,
      type: row.type,
      cost_id: part.place.costId,
      amount: part.amount,
      whole_amount: amount(row.amount),
      own_amount: part.own,
      original_currency: row.originalCurrency,
      original_amount: part.originalAmount,
      fee_amount: part.feeAmount,
      vat_amount: part.vatAmount,
      vat_settlement: row.vatSettlement,
      date: row.date,
      payee: row.payee,
      category: row.category,
      notes: row.notes,
      status: row.status,
      is_refund: row.isRefund,
    })),
  }));
}

/** The plan and the payments have to come from the same moment for the figures to agree. */
const readTogether = <Result>(work: (tx: LedgerTransaction) => Promise<Result>) =>
  db.transaction(work, { isolationLevel: "repeatable read", accessMode: "read only" });

/** Every project with its plan and payments, newest first. */
export async function list(workspaceId: string) {
  workspaceIdSchema.parse(workspaceId);
  return readTogether((tx) => load(tx, workspaceId));
}

export async function get(workspaceId: string, id: string) {
  workspaceIdSchema.parse(workspaceId);
  idSchema.parse(id);
  const [project] = await readTogether((tx) => load(tx, workspaceId, id));
  if (!project) throw new Error("Project not found or unauthorized");
  return project;
}

/** A project's line in a list. */
export function summarise(project: ApiProject): ApiProjectSummary {
  const r = projectProfit(project);
  const [first] = project.products;
  return {
    id: project.id,
    name: project.name,
    client_id: project.client_id,
    client_name: project.client_name,
    status: project.status,
    is_priced: r.priced,
    sale: fromMinorUnits(r.expectedSale),
    expected_cost: fromMinorUnits(r.cost.expected),
    expected_profit: fromMinorUnits(r.expectedProfit),
    received_less_spent: fromMinorUnits(r.receivedLessSpent),
    agreed_with_vat: fromMinorUnits(r.agreed.gross),
    received_with_vat: fromMinorUnits(r.received.gross),
    client_to_pay_with_vat: fromMinorUnits(r.due.gross),
    client_to_pay_vat: fromMinorUnits(r.due.vat),
    you_to_pay_with_vat: fromMinorUnits(r.cost.left.gross),
    you_to_pay_vat: fromMinorUnits(r.cost.left.vat),
    price_vat: first ? { mode: first.vat_mode, rate_basis_points: first.vat_rate_basis_points } : null,
  };
}

/** The accounts and categories used last on any project, so the forms can start with them. */
export async function formDefaults(workspaceId: string): Promise<ApiProjectDefaults> {
  workspaceIdSchema.parse(workspaceId);
  const kind = sql<ProjectCostGroup | "sale">`coalesce(${projectCosts.costGroup}::text, 'sale')`;
  const costId = sql`coalesce(${invoicePayments.projectCostId}, ${transactions.projectCostId})`;
  const newest = [desc(transactions.createdAt), desc(transactions.id)];
  const [[last], used] = await Promise.all([
    db
      .select({ accountId: transactions.accountId })
      .from(transactions)
      .where(and(
        eq(transactions.workspaceId, workspaceId),
        countsOnProject(),
        eq(transactions.type, "expense"),
      ))
      .orderBy(...newest)
      .limit(1),
    db
      .selectDistinctOn([kind], { kind, category: transactions.category, accountId: transactions.accountId })
      .from(transactions)
      .leftJoin(invoicePayments, and(eq(invoicePayments.transactionId, transactions.id), isNotNull(invoicePayments.projectId)))
      .leftJoin(projectCosts, eq(projectCosts.id, costId))
      .where(and(
        eq(transactions.workspaceId, workspaceId),
        or(isNotNull(transactions.projectId), isNotNull(invoicePayments.projectId)),
        // A refund has a category from the other side, which its cost cannot use.
        or(
          and(eq(transactions.type, "expense"), sql`${costId} is not null`, eq(transactions.isRefund, false)),
          and(eq(transactions.type, "income"), sql`${costId} is null`),
        ),
      ))
      .orderBy(kind, ...newest),
  ]);
  const saleAccountId = used.find((row) => row.kind === "sale")?.accountId;
  return {
    account_id: last?.accountId ?? null,
    ...(saleAccountId && { sale_account_id: saleAccountId }),
    categories: Object.fromEntries(used.map((row) => [row.kind, row.category])),
  };
}

// ─── Payments that could join a project ──────────────────────────────────────

/** The client page counts these through the outgoing, so on a project they would count twice. */
const settlesClientOutgoing = (executor: LedgerReader, transactionId: typeof transactions.id | string) =>
  executor
    .select({ id: recurringMoneySettlements.id })
    .from(recurringMoneySettlements)
    .innerJoin(recurringMoneyOccurrences, eq(recurringMoneyOccurrences.id, recurringMoneySettlements.occurrenceId))
    .where(and(
      eq(recurringMoneySettlements.transactionId, transactionId),
      isNotNull(recurringMoneyOccurrences.clientId),
    ));

const attachable = (workspaceId: string, type: "income" | "expense") => and(
  eq(transactions.workspaceId, workspaceId),
  eq(transactions.type, type),
  isNull(transactions.projectId),
  // What an invoice places stays there, so there has to be something else to move.
  hasOwnPart,
  // Money back from a supplier is not the client paying.
  type === "income" ? eq(transactions.isRefund, false) : undefined,
  eq(transactions.vatSettlement, false),
  notExists(settlesClientOutgoing(db, transactions.id)),
);

const attachableQuery = () => db
  .select({ payment: transactions, clientName: clients.name })
  .from(transactions)
  .leftJoin(clients, eq(clients.id, transactions.clientId));

/** Only the part that would move, because the rest counts where its invoices belong. */
function attachableResponse(
  partsOf: PartReader,
  { payment, clientName }: { payment: typeof transactions.$inferSelect; clientName: string | null },
): ApiAttachablePayment {
  const part = partsOf(payment, { ownOnly: true })[0];
  return {
    id: payment.id,
    type: payment.type,
    amount: part.amount,
    whole_amount: amount(payment.amount),
    original_currency: payment.originalCurrency,
    original_amount: part.originalAmount,
    fee_amount: part.feeAmount,
    vat_amount: part.vatAmount,
    date: payment.date,
    payee: payment.payee,
    category: payment.category,
    client_name: clientName,
    is_refund: payment.isRefund,
  };
}

/** Payments that are not on a project yet, newest first. */
export async function listAttachable(workspaceId: string, input: { type: string | null; search: string }) {
  workspaceIdSchema.parse(workspaceId);
  const { type, search } = attachablePaymentsSchema.parse(input);
  const pattern = `%${search}%`;
  const rows = await attachableQuery()
    .where(and(
      attachable(workspaceId, type),
      search
        ? or(
            ilike(transactions.payee, pattern),
            ilike(transactions.category, pattern),
            ilike(transactions.notes, pattern),
          )
        : undefined,
    ))
    .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
    .limit(ATTACHABLE_LIMIT);
  const partsOf = await partReader(db, workspaceId);
  return rows.map((row) => attachableResponse(partsOf, row));
}

/** A payment of the same amount within a week, which may be the one about to be typed in. */
export async function findSamePayment(
  workspaceId: string,
  input: { type: string | null; amount: number; date: string | null },
) {
  workspaceIdSchema.parse(workspaceId);
  const { type, amount: total, date } = samePaymentSchema.parse(input);
  const daysApart = sql`abs(${transactions.date} - ${date}::date)`;
  const [row] = await attachableQuery()
    .where(and(
      attachable(workspaceId, type),
      // One that is partly on a project already is not waiting to be put on one.
      not(countsOnProject()!),
      eq(transactions.amount, String(total)),
      sql`${daysApart} <= 7`,
    ))
    .orderBy(daysApart, desc(transactions.createdAt), desc(transactions.id))
    .limit(1);
  return row ? attachableResponse(await partReader(db, workspaceId), row) : null;
}

// ─── Rules shared by every change ────────────────────────────────────────────

/** Changes wait for the workspace ledger, so payments, VAT and the currency cannot move meanwhile. */
function change<Result>(workspaceId: string, work: (tx: LedgerTransaction) => Promise<Result>) {
  workspaceIdSchema.parse(workspaceId);
  return db.transaction(async (tx) => {
    await lockWorkspaceLedger(tx, workspaceId);
    return work(tx);
  });
}

export async function assertProject(executor: LedgerReader, workspaceId: string, id: string) {
  idSchema.parse(id);
  const [row] = await executor
    .select({ clientId: projects.clientId })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw new Error("Project not found or unauthorized");
  return row;
}

interface Price {
  currency?: string | null;
  vatMode: "none" | "plus" | "included" | "amount";
}

async function assertPrices(executor: LedgerReader, workspaceId: string, prices: Price[]) {
  const [workspace] = await executor
    .select({ currency: workspaces.currency, vatStartDate: workspaces.vatStartDate })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  for (const { currency, vatMode } of prices) {
    if (currency && currency === workspace?.currency) {
      throw new ProjectError(`This workspace already uses ${currency}, so that price needs no rate`);
    }
    if (vatMode === "none") continue;
    if (!workspace?.vatStartDate) throw new ProjectError("Turn on VAT in Settings before using it in a price");
    if (currency) throw new ProjectError(`A price in ${currency} has no UK VAT`);
  }
}

async function assertNoPayments(executor: LedgerReader, workspaceId: string, costId: string) {
  const [payment] = await executor
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.workspaceId, workspaceId), countsOnProject({ costId })))
    .limit(1);
  // Without its cost, a refund would read as the client paying.
  if (payment) throw new ProjectError("Payments are recorded on this cost. Move them or take them off the project first");
}

async function nextPosition(
  executor: LedgerReader,
  table: typeof projectCosts | typeof projectProducts,
  projectId: string,
) {
  const [row] = await executor
    .select({ next: sql<number>`coalesce(max(${table.sortOrder}) + 1, 0)`.mapWith(Number) })
    .from(table)
    .where(eq(table.projectId, projectId));
  return row.next;
}

// ─── Projects ────────────────────────────────────────────────────────────────

export async function create(workspaceId: string, input: unknown) {
  const { name, clientId, notes, product } = projectCreateSchema.parse(input);
  const userId = await ownerUserId(workspaceId);
  return change(workspaceId, async (tx) => {
    if (clientId) await clientsService.assertInWorkspace(workspaceId, clientId, tx);
    const id = crypto.randomUUID();
    await tx.insert(projects).values({ id, userId, workspaceId, name, clientId: clientId ?? null, notes: notes || null });
    if (product) await insertProduct(tx, workspaceId, id, product);
    return id;
  });
}

export async function update(workspaceId: string, id: string, input: unknown) {
  const { name, clientId, status, notes } = projectUpdateSchema.parse(input);
  return change(workspaceId, async (tx) => {
    const existing = await assertProject(tx, workspaceId, id);
    if (clientId) await clientsService.assertInWorkspace(workspaceId, clientId, tx);
    if (clientId !== undefined && clientId !== existing.clientId) {
      await clientsService.forgetBilledCosts(tx, workspaceId, eq(invoices.projectId, id));
    }
    await tx
      .update(projects)
      .set({
        name,
        clientId,
        status,
        ...(notes !== undefined && { notes: notes || null }),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, id));
  });
}

/**
 * Its payments stay in Transactions. The invoices sent for it stay with its client, and money
 * already matched to them counts nowhere, because it was never for costs billed to them.
 */
export async function remove(workspaceId: string, id: string) {
  return change(workspaceId, async (tx) => {
    const { clientId } = await assertProject(tx, workspaceId, id);
    // With the project gone, there is nothing left to ask about a payment on its invoices.
    await tx
      .update(invoicePayments)
      .set({ needsCheck: false })
      .where(inArray(invoicePayments.invoiceId, tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.projectId, id))));
    if (clientId) {
      await tx
        .update(invoices)
        .set({ projectId: null, clientId, updatedAt: new Date() })
        .where(and(eq(invoices.projectId, id), eq(invoices.direction, "sent")));
    }
    await tx.delete(projects).where(eq(projects.id, id));
  });
}

// ─── What it sells ───────────────────────────────────────────────────────────

type ProductInput = ReturnType<typeof projectProductSchema.parse>;

const productValues = ({ name, quantity, unitPrice, vatMode, vatRateBasisPoints }: ProductInput) => ({
  name,
  quantity,
  unitPrice: stored(unitPrice),
  vatMode,
  vatRateBasisPoints: vatRateBasisPoints ?? null,
});

const supplierValues = (name: string, supplier: NonNullable<ProductInput["supplier"]>) => ({
  name,
  plannedAmount: String(supplier.unitPrice),
  plannedCurrency: supplier.currency ?? null,
  plannedRate: stored(supplier.rate),
  vatMode: supplier.vatMode,
  vatRateBasisPoints: supplier.vatRateBasisPoints ?? null,
});

async function insertProduct(tx: LedgerTransaction, workspaceId: string, projectId: string, product: ProductInput) {
  await assertPrices(tx, workspaceId, [product, ...(product.supplier ? [product.supplier] : [])]);
  const id = crypto.randomUUID();
  await tx.insert(projectProducts).values({
    id,
    workspaceId,
    projectId,
    ...productValues(product),
    sortOrder: await nextPosition(tx, projectProducts, projectId),
  });
  if (product.supplier) await insertSupplierPrice(tx, workspaceId, projectId, id, product.name, product.supplier);
  return id;
}

async function insertSupplierPrice(
  tx: LedgerTransaction,
  workspaceId: string,
  projectId: string,
  productId: string,
  name: string,
  supplier: NonNullable<ProductInput["supplier"]>,
) {
  await tx.insert(projectCosts).values({
    id: crypto.randomUUID(),
    workspaceId,
    projectId,
    productId,
    costGroup: "production",
    ...supplierValues(name, supplier),
    sortOrder: await nextPosition(tx, projectCosts, projectId),
  });
}

export async function addProduct(workspaceId: string, projectId: string, input: unknown) {
  const product = projectProductSchema.parse(input);
  return change(workspaceId, async (tx) => {
    await assertProject(tx, workspaceId, projectId);
    return insertProduct(tx, workspaceId, projectId, product);
  });
}

async function supplierPriceOf(executor: LedgerReader, productId: string) {
  const [row] = await executor
    .select({ id: projectCosts.id })
    .from(projectCosts)
    .where(eq(projectCosts.productId, productId))
    .limit(1);
  return row ?? null;
}

async function assertProduct(executor: LedgerReader, workspaceId: string, projectId: string, id: string) {
  await assertProject(executor, workspaceId, projectId);
  idSchema.parse(id);
  const [row] = await executor
    .select({ id: projectProducts.id })
    .from(projectProducts)
    .where(and(eq(projectProducts.id, id), eq(projectProducts.projectId, projectId)))
    .limit(1);
  if (!row) throw new Error("Product not found or unauthorized");
}

/** Replaces the product and its supplier price together. */
export async function updateProduct(workspaceId: string, projectId: string, id: string, input: unknown) {
  const product = projectProductSchema.parse(input);
  return change(workspaceId, async (tx) => {
    await assertProduct(tx, workspaceId, projectId, id);
    const { supplier } = product;
    await assertPrices(tx, workspaceId, [product, ...(supplier ? [supplier] : [])]);
    const updatedAt = new Date();
    await tx.update(projectProducts).set({ ...productValues(product), updatedAt }).where(eq(projectProducts.id, id));
    const existing = await supplierPriceOf(tx, id);
    if (existing && supplier) {
      await tx
        .update(projectCosts)
        .set({ ...supplierValues(product.name, supplier), updatedAt })
        .where(eq(projectCosts.id, existing.id));
    } else if (existing) {
      await assertNoPayments(tx, workspaceId, existing.id);
      await tx.delete(projectCosts).where(eq(projectCosts.id, existing.id));
    } else if (supplier) {
      await insertSupplierPrice(tx, workspaceId, projectId, id, product.name, supplier);
    }
  });
}

export async function removeProduct(workspaceId: string, projectId: string, id: string) {
  return change(workspaceId, async (tx) => {
    await assertProduct(tx, workspaceId, projectId, id);
    const supplier = await supplierPriceOf(tx, id);
    if (supplier) await assertNoPayments(tx, workspaceId, supplier.id);
    await tx.delete(projectProducts).where(eq(projectProducts.id, id));
  });
}

// ─── What it costs ───────────────────────────────────────────────────────────

type CostInput = ReturnType<typeof projectCostSchema.parse>;

async function costValues(
  executor: LedgerReader,
  workspaceId: string,
  projectId: string,
  cost: CostInput,
  existingId?: string,
) {
  await assertPrices(executor, workspaceId, [cost]);
  if (cost.shareBasisPoints > 0) {
    const [others] = await executor
      .select({ total: sql<number>`coalesce(sum(${projectCosts.shareBasisPoints}), 0)`.mapWith(Number) })
      .from(projectCosts)
      .where(and(eq(projectCosts.projectId, projectId), existingId ? ne(projectCosts.id, existingId) : undefined));
    const total = others.total + cost.shareBasisPoints;
    if (total > 10_000) {
      throw new ProjectError(`Shares would add up to ${total / 100}%. The most is 100%`);
    }
  }
  return {
    costGroup: cost.group,
    name: cost.name,
    plannedAmount: String(cost.plannedAmount),
    plannedCurrency: cost.currency ?? null,
    plannedRate: stored(cost.rate),
    vatMode: cost.vatMode,
    vatRateBasisPoints: cost.vatRateBasisPoints ?? null,
    plannedVatAmount: stored(cost.plannedVatAmount),
    shareBasisPoints: cost.shareBasisPoints,
  };
}

async function insertCost(tx: LedgerTransaction, workspaceId: string, projectId: string, input: unknown) {
  const id = crypto.randomUUID();
  await tx.insert(projectCosts).values({
    id,
    workspaceId,
    projectId,
    ...await costValues(tx, workspaceId, projectId, projectCostSchema.parse(input)),
    sortOrder: await nextPosition(tx, projectCosts, projectId),
  });
  return id;
}

export async function addCost(workspaceId: string, projectId: string, input: unknown) {
  return change(workspaceId, async (tx) => {
    await assertProject(tx, workspaceId, projectId);
    return insertCost(tx, workspaceId, projectId, input);
  });
}

export async function findCost(executor: LedgerReader, projectId: string, id: string) {
  idSchema.parse(id);
  const [row] = await executor
    .select({ id: projectCosts.id, productId: projectCosts.productId, vatMode: projectCosts.vatMode })
    .from(projectCosts)
    .where(and(eq(projectCosts.id, id), eq(projectCosts.projectId, projectId)))
    .limit(1);
  if (!row) throw new Error("Cost not found or unauthorized");
  return row;
}

/** Either replaces the plan for a cost, or only says whether more will be paid on it. */
export async function updateCost(workspaceId: string, projectId: string, id: string, input: object) {
  return change(workspaceId, async (tx) => {
    await assertProject(tx, workspaceId, projectId);
    const existing = await findCost(tx, projectId, id);
    let values;
    if ("isFinal" in input) {
      values = projectCostFinalSchema.parse(input);
    } else {
      if (existing.productId) throw new ProjectError("Change this price where you change what you are selling");
      values = await costValues(tx, workspaceId, projectId, projectCostSchema.parse(input), id);
    }
    await tx.update(projectCosts).set({ ...values, updatedAt: new Date() }).where(eq(projectCosts.id, id));
  });
}

export async function removeCost(workspaceId: string, projectId: string, id: string) {
  return change(workspaceId, async (tx) => {
    await assertProject(tx, workspaceId, projectId);
    const existing = await findCost(tx, projectId, id);
    if (existing.productId) throw new ProjectError("Remove this price where you change what you are selling");
    await assertNoPayments(tx, workspaceId, id);
    await tx.delete(projectCosts).where(eq(projectCosts.id, id));
  });
}

// ─── A payment's place on a project ──────────────────────────────────────────

export interface PaymentProjectInput {
  projectId?: string | null;
  projectCostId?: string | null;
  /** A cost to add to the project and put the payment on. */
  newProjectCost?: unknown;
}

type PaymentProject = Pick<typeof transactions.$inferSelect, "projectId" | "projectCostId">;

/** Refuses a payment that already counts in full for a client, through an outgoing billed to them. */
export async function assertCanJoinProject(executor: LedgerReader, transactionId: string) {
  if ((await settlesClientOutgoing(executor, transactionId).limit(1)).length > 0) {
    throw new ProjectError(
      "This payment settles an outgoing billed to a client, so it already counts there and cannot join a project",
    );
  }
}

/** The project and cost to store for a payment. Call with the workspace ledger locked. */
export async function resolvePaymentProject(
  tx: LedgerTransaction,
  workspaceId: string,
  payment: {
    type: "expense" | "giving" | "income";
    clientId: string | null;
    vatSettlement: boolean;
    isRefund: boolean;
  },
  input: PaymentProjectInput,
  existing?: Pick<typeof transactions.$inferSelect, "id" | "type" | "isRefund"> & PaymentProject,
): Promise<PaymentProject> {
  const projectId = input.projectId === undefined ? existing?.projectId ?? null : input.projectId;
  if (!projectId) {
    if (input.projectCostId || input.newProjectCost) throw new ProjectError("Choose the project this cost belongs to");
    return { projectId: null, projectCostId: null };
  }
  if (payment.type === "giving") throw new ProjectError("Giving cannot belong to a project");
  if (payment.vatSettlement) throw new ProjectError("A payment to or from HMRC cannot belong to a project");
  if (payment.clientId) {
    throw new ProjectError("A payment on a project takes its client from the project. Leave the client empty");
  }

  const moved = projectId !== existing?.projectId;
  if (moved) {
    await assertProject(tx, workspaceId, projectId);
    if (existing) await assertCanJoinProject(tx, existing.id);
  }
  if (input.newProjectCost) {
    if (input.projectCostId) throw new ProjectError("Choose a cost or name a new one, not both");
    return { projectId, projectCostId: await insertCost(tx, workspaceId, projectId, input.newProjectCost) };
  }
  const projectCostId = input.projectCostId !== undefined
    ? input.projectCostId
    : moved ? null : existing.projectCostId;
  if (projectCostId && (moved || projectCostId !== existing.projectCostId)) await findCost(tx, projectId, projectCostId);
  const placed = moved || input.projectCostId !== undefined || payment.type !== existing.type
    || payment.isRefund !== existing.isRefund;
  // Income with no cost is the client paying, which a refund is not.
  if (placed && (payment.type === "expense" || payment.isRefund) && !projectCostId) {
    throw new ProjectError("Choose what this payment was for on the project");
  }
  return { projectId, projectCostId };
}
