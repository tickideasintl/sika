import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as txService from "@/lib/db/transactions";
import { rebillVatResponse, vatResponse } from "@/lib/db/vat";
import { RefundError } from "@/lib/db/refunds";
import { ProjectError } from "@/lib/project-profit";
import { VatError } from "@/lib/vat";
import { checkRateLimit } from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";

// ─── Pagination defaults & guards ────────────────────────────────────────────

const DEFAULT_PAGE = 0;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 1000;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/** Map DB row → stable API response shape. */
function toTransaction(row: Awaited<ReturnType<typeof txService.list>>[number]) {
  return {
    id: row.id,
    amount: Number(row.amount),
    gross_income_amount: row.grossIncomeAmount == null ? null : Number(row.grossIncomeAmount),
    ...txService.foreignPaymentResponse(row),
    ...vatResponse(row),
    date: row.date,
    type: row.type,
    is_refund: row.isRefund,
    account_id: row.accountId ?? null,
    status: row.status,
    needs_review: row.needsReview,
    assigned_to_user_id: row.assignedToUserId ?? null,
    reviewed_at: row.reviewedAt ? new Date(row.reviewedAt).toISOString() : null,
    reviewed_by_user_id: row.reviewedByUserId ?? null,
    category: row.category,
    payee: row.payee ?? null,
    client_id: row.clientId ?? null,
    ...rebillVatResponse(row),
    project_id: row.projectId,
    project_cost_id: row.projectCostId,
    giving_recipient_id: row.givingRecipientId ?? null,
    giving_designation_id: row.givingDesignationId ?? null,
    notes: row.notes ?? null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    receipt_url: row.receiptStorageId ?? null,
    created_at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    updated_at: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    const { actorUserId, workspaceId } = await requireAuthWithWorkspace("viewer");

    const sp = request.nextUrl.searchParams;

    // Parse filters
    const type = sp.get("type") as txService.ListFilters["type"] | null;
    const accountId = sp.get("accountId") ?? undefined;
    const status = sp.get("status") as txService.ListFilters["status"] | null;
    const needsReview = sp.get("needsReview");
    const assignee = sp.get("assignee");
    const category = sp.get("category") ?? undefined;
    const clientId = sp.get("clientId") ?? undefined;
    const tag = sp.get("tag") ?? undefined;
    const startDate = sp.get("startDate") ?? undefined;
    const endDate = sp.get("endDate") ?? undefined;
    const search = sp.get("search") ?? undefined;

    if (needsReview !== null && needsReview !== "true" && needsReview !== "false") {
      return NextResponse.json(
        { error: "Invalid needsReview filter: expected true or false" },
        { status: 400 },
      );
    }

    const filters: txService.ListFilters = {
      ...(type && { type }),
      ...(accountId && { accountId }),
      ...(status && { status }),
      ...(needsReview === "true" && { needsReview: true }),
      ...(needsReview === "false" && { needsReview: false }),
      ...(assignee === "me" && { assignedToUserId: actorUserId }),
      ...(assignee === "unassigned" && { assignedToUserId: null }),
      ...(category && { category }),
      ...(clientId && { clientId }),
      ...(tag && { tag }),
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
      ...(search && { search }),
    };

    // Parse pagination
    const rawPage = sp.has("page")
      ? parseInt(sp.get("page")!, 10)
      : DEFAULT_PAGE;

    if (sp.has("page") && (isNaN(rawPage) || rawPage < 0 || rawPage > MAX_PAGE)) {
      return NextResponse.json(
        { error: `Invalid page: must be between 0 and ${MAX_PAGE}` },
        { status: 400 },
      );
    }

    const page = rawPage;
    const pageSize = sp.has("pageSize")
      ? clamp(
          parseInt(sp.get("pageSize")!, 10) || DEFAULT_PAGE_SIZE,
          1,
          MAX_PAGE_SIZE,
        )
      : DEFAULT_PAGE_SIZE;

    const result = await txService.listPaginated(
      workspaceId,
      filters,
      page,
      pageSize,
    );

    return NextResponse.json({
      transactions: result.rows.map(toTransaction),
      page: result.page,
      pageSize: result.pageSize,
      hasMore: result.hasMore,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? "Validation error" },
        { status: 400 },
      );
    }
    console.error("Failed to fetch transactions:", error);
    return NextResponse.json(
      { error: "Failed to fetch transactions" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const rateKey = `${request.headers.get("x-forwarded-for") ?? "local"}:transactions:create`;
    const rateLimit = checkRateLimit(rateKey, { limit: 60, windowMs: 60_000 });
    if (!rateLimit.success) {
      return NextResponse.json(
        { error: "Too many requests. Please try again shortly." },
        { status: 429 },
      );
    }

    const { workspaceId } = await requireAuthWithWorkspace();
    const body = await request.json();

    const receiptStorageId = body.receiptStorageId ?? body.receipt_url ?? null;

    const row = await txService.create(workspaceId, {
      amount: body.amount,
      grossIncomeAmount: body.grossIncomeAmount ?? body.gross_income_amount,
      originalCurrency: body.originalCurrency ?? body.original_currency,
      originalAmount: body.originalAmount ?? body.original_amount,
      feeAmount: body.feeAmount ?? body.fee_amount,
      vatAmount: body.vatAmount ?? body.vat_amount,
      vatSettlement: body.vatSettlement ?? body.vat_settlement,
      date: body.date,
      type: body.type,
      isRefund: body.isRefund ?? body.is_refund,
      accountId: body.accountId ?? body.account_id,
      status: body.status,
      category: body.category,
      payee: body.payee ?? null,
      clientId: body.clientId ?? body.client_id ?? null,
      projectId: body.projectId ?? body.project_id,
      projectCostId: body.projectCostId ?? body.project_cost_id,
      newProjectCost: body.newProjectCost,
      rebillVatMode: body.rebillVatMode ?? body.rebill_vat_mode,
      rebillVatRateBasisPoints: body.rebillVatRateBasisPoints ?? body.rebill_vat_rate_basis_points,
      invoiceId: body.invoiceId,
      invoiceMatches: body.invoiceMatches,
      givingRecipientId: body.givingRecipientId ?? body.giving_recipient_id ?? null,
      givingDesignationId: body.givingDesignationId ?? body.giving_designation_id ?? null,
      notes: body.notes ?? null,
      tags: Array.isArray(body.tags) ? body.tags : [],
      receiptStorageId,
    });

    return NextResponse.json(
      { id: row.id, transaction: toTransaction(row) },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? "Validation error" },
        { status: 400 },
      );
    }
    if (
      error instanceof txService.GivingAttributionError ||
      error instanceof txService.ForeignPaymentError ||
      error instanceof VatError ||
      error instanceof ProjectError ||
      error instanceof RefundError
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && error.message.includes("not found")) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("Failed to create transaction:", error);
    return NextResponse.json(
      { error: "Failed to create transaction" },
      { status: 500 },
    );
  }
}
