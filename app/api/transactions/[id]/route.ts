import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as txService from "@/lib/db/transactions";
import { rebillVatResponse, vatResponse } from "@/lib/db/vat";
import { RefundError } from "@/lib/db/refunds";
import { ProjectError } from "@/lib/project-profit";
import { VatError } from "@/lib/vat";
import * as documentsService from "@/lib/db/transaction-documents";
import { RecurringMoneyConstraintError } from "@/lib/recurring-money-occurrences";
import { deleteStoredDocument, isStorageConfigured } from "@/lib/storage";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";

/** Map DB row → stable API response shape. */
function toTransaction(row: NonNullable<Awaited<ReturnType<typeof txService.getById>>>) {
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

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;

    const row = await txService.getById(workspaceId, id);
    if (!row) {
      return NextResponse.json(
        { error: "Transaction not found" },
        { status: 404 },
      );
    }

    return NextResponse.json({ transaction: toTransaction(row) });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Failed to fetch transaction:", error);
    return NextResponse.json(
      { error: "Failed to fetch transaction" },
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { actorUserId, workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const body = await request.json();

    const receiptStorageId = body.receiptStorageId !== undefined
      ? body.receiptStorageId
      : body.receipt_url !== undefined
        ? body.receipt_url
        : undefined;

    const row = await txService.update(workspaceId, id, {
      ...(body.amount !== undefined && { amount: body.amount }),
      ...("grossIncomeAmount" in body && { grossIncomeAmount: body.grossIncomeAmount }),
      ...("gross_income_amount" in body && { grossIncomeAmount: body.gross_income_amount }),
      ...("originalCurrency" in body && { originalCurrency: body.originalCurrency }),
      ...("original_currency" in body && { originalCurrency: body.original_currency }),
      ...("originalAmount" in body && { originalAmount: body.originalAmount }),
      ...("original_amount" in body && { originalAmount: body.original_amount }),
      ...("feeAmount" in body && { feeAmount: body.feeAmount }),
      ...("fee_amount" in body && { feeAmount: body.fee_amount }),
      ...("vatAmount" in body && { vatAmount: body.vatAmount }),
      ...("vat_amount" in body && { vatAmount: body.vat_amount }),
      ...("vatSettlement" in body && { vatSettlement: body.vatSettlement }),
      ...("vat_settlement" in body && { vatSettlement: body.vat_settlement }),
      ...(body.date !== undefined && { date: body.date }),
      ...(body.type !== undefined && { type: body.type }),
      ...(body.isRefund !== undefined && { isRefund: body.isRefund }),
      ...(body.is_refund !== undefined && { isRefund: body.is_refund }),
      ...("accountId" in body && { accountId: body.accountId }),
      ...("account_id" in body && { accountId: body.account_id }),
      ...(body.status !== undefined && { status: body.status }),
      ...(body.needsReview !== undefined && { needsReview: body.needsReview }),
      ...("assignedToUserId" in body && { assignedToUserId: body.assignedToUserId }),
      ...("assigned_to_user_id" in body && { assignedToUserId: body.assigned_to_user_id }),
      ...(body.category !== undefined && { category: body.category }),
      ...("payee" in body && { payee: body.payee }),
      // `in` rather than `??` so an explicit null clears the attribution.
      ...("clientId" in body && { clientId: body.clientId }),
      ...("client_id" in body && { clientId: body.client_id }),
      ...("projectId" in body && { projectId: body.projectId }),
      ...("project_id" in body && { projectId: body.project_id }),
      ...("projectCostId" in body && { projectCostId: body.projectCostId }),
      ...("project_cost_id" in body && { projectCostId: body.project_cost_id }),
      ...("newProjectCost" in body && { newProjectCost: body.newProjectCost }),
      ...("rebillVatMode" in body && { rebillVatMode: body.rebillVatMode }),
      ...("rebill_vat_mode" in body && { rebillVatMode: body.rebill_vat_mode }),
      ...("rebillVatRateBasisPoints" in body && { rebillVatRateBasisPoints: body.rebillVatRateBasisPoints }),
      ...("rebill_vat_rate_basis_points" in body && { rebillVatRateBasisPoints: body.rebill_vat_rate_basis_points }),
      ...("invoiceId" in body && { invoiceId: body.invoiceId }),
      ...("invoiceMatches" in body && { invoiceMatches: body.invoiceMatches }),
      ...("givingRecipientId" in body && { givingRecipientId: body.givingRecipientId }),
      ...("giving_recipient_id" in body && { givingRecipientId: body.giving_recipient_id }),
      ...("givingDesignationId" in body && {
        givingDesignationId: body.givingDesignationId,
      }),
      ...("giving_designation_id" in body && {
        givingDesignationId: body.giving_designation_id,
      }),
      ...(body.notes !== undefined && { notes: body.notes }),
      ...(body.tags !== undefined && { tags: body.tags }),
      ...(receiptStorageId !== undefined && { receiptStorageId }),
    }, actorUserId);

    return NextResponse.json({
      success: true,
      transaction: toTransaction(row),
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
    if (
      error instanceof txService.GivingAttributionError ||
      error instanceof txService.ForeignPaymentError ||
      error instanceof VatError ||
      error instanceof ProjectError ||
      error instanceof RefundError
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof RecurringMoneyConstraintError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (
      error instanceof Error &&
      (error.message.includes("not found") ||
        error.message.includes("unauthorized"))
    ) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("Failed to update transaction:", error);
    return NextResponse.json(
      { error: "Failed to update transaction" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;

    const documents = await documentsService.listForTransactionDeletion(workspaceId, id);
    await txService.remove(workspaceId, id);
    if (isStorageConfigured()) {
      await Promise.all(
        documents.map(async (document) => {
          if (/^https?:\/\//i.test(document.storageKey)) return;
          await deleteStoredDocument(workspaceId, document.storageKey).catch((error) => {
            console.error("Failed to delete stored transaction document:", error);
          });
        }),
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (
      error instanceof Error &&
      (error.message.includes("not found") ||
        error.message.includes("unauthorized"))
    ) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error("Failed to delete transaction:", error);
    return NextResponse.json(
      { error: "Failed to delete transaction" },
      { status: 500 },
    );
  }
}
