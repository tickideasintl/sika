import { NextRequest, NextResponse } from "next/server";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import { errorResponse } from "@/lib/api-errors";
import { getCurrentUtcDate, getPeriodMonthFromDate } from "@/lib/outgoings-date";
import * as recurringMoneyService from "@/lib/db/recurring-outgoings";
import { rebillVatResponse } from "@/lib/db/vat";
import * as recurringMoneyOccurrences from "@/lib/recurring-money-occurrences";
import {
  getNextScheduledAmountChange,
  isScheduleActiveOnDate,
  resolveEffectiveAmount,
} from "@/lib/recurring-schedule";

type AmountChangeRow = Awaited<ReturnType<typeof recurringMoneyService.listAmountChanges>>[number];

function toAmountChange(row: AmountChangeRow) {
  return {
    id: row.id,
    amount: row.amount,
    effective_from: row.effectiveFrom,
    note: row.note,
    created_at: row.createdAt.toISOString(),
  };
}

function toRecurringMoney(
  row: Awaited<ReturnType<typeof recurringMoneyService.list>>[number],
  changes: AmountChangeRow[],
  today: string,
) {
  const effectiveAmount = resolveEffectiveAmount(Number(row.amount), changes, today);
  const nextChange = getNextScheduledAmountChange(changes, today);
  return {
    id: row.id,
    name: row.name,
    amount: effectiveAmount,
    effective_amount: effectiveAmount,
    type: row.type,
    day_of_month: row.dayOfMonth,
    frequency: row.frequency,
    category: row.category,
    payee: row.vendor,
    client_id: row.clientId,
    client_name: row.clientName,
    giving_recipient_id: row.givingRecipientId,
    giving_recipient_name: row.givingRecipientName,
    giving_designation_id: row.givingDesignationId,
    giving_designation_name: row.givingDesignationName,
    rebill_mode: row.rebillMode,
    rebill_amount: row.rebillAmount === null ? null : Number(row.rebillAmount),
    ...rebillVatResponse(row),
    start_date: row.startDate,
    end_date: row.endDate,
    notes: row.notes,
    is_active: row.isActive,
    amount_changes: changes.map(toAmountChange),
    next_amount_change: nextChange ? toAmountChange(nextChange) : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const typeParam = request.nextUrl.searchParams.get("type");
    const type =
      typeParam === "income" || typeParam === "expense" || typeParam === "giving"
        ? typeParam
        : undefined;
    const today = getCurrentUtcDate();
    const periodMonth =
      request.nextUrl.searchParams.get("periodMonth") ??
      getPeriodMonthFromDate(today);
    const [rows, { occurrences }, allAmountChanges, paidVat] = await Promise.all([
      recurringMoneyService.list(workspaceId, undefined, type),
      recurringMoneyOccurrences.month(workspaceId, periodMonth),
      recurringMoneyService.listAmountChanges(workspaceId),
      recurringMoneyService.listPaidVat(workspaceId),
    ]);
    const changesBySchedule = new Map<string, AmountChangeRow[]>();
    for (const change of allAmountChanges) {
      const list = changesBySchedule.get(change.recurringMoneyId);
      if (list) list.push(change);
      else changesBySchedule.set(change.recurringMoneyId, [change]);
    }
    const occurrenceById = new Map(
      occurrences.map((occurrence) => [occurrence.recurringMoneyId, occurrence]),
    );
    const items = rows.map((row) => {
      const occurrence = occurrenceById.get(row.id);
      const changes = changesBySchedule.get(row.id) ?? [];
      const mapped = toRecurringMoney(row, changes, today);
      return {
        ...mapped,
        paid_vat: (paidVat.get(row.id) ?? []).map(({ vatMode, vatRateBasisPoints, count }) => ({
          rebill_vat_mode: vatMode,
          rebill_vat_rate_basis_points: vatRateBasisPoints,
          count,
        })),
        occurrence: occurrence
          ? {
              id: occurrence.id,
              state: occurrence.state,
              status: occurrence.status,
              due_date: occurrence.dueDate,
              expected_amount: occurrence.expectedAmount,
              recorded_amount: occurrence.recordedAmount,
              outstanding_amount: occurrence.outstandingAmount,
              overpaid_amount: occurrence.overpaidAmount,
              settlements: occurrence.settlements.map((settlement) => ({
                transaction_id: settlement.transactionId,
                provenance: settlement.provenance,
              })),
            }
          : null,
      };
    });
    const active = rows.filter((row) => isScheduleActiveOnDate(row, today));
    const effectiveForRow = (row: (typeof rows)[number]) =>
      resolveEffectiveAmount(Number(row.amount), changesBySchedule.get(row.id) ?? [], today);
    const summary = type === "expense"
      ? await recurringMoneyService.getMonthlyTotal(workspaceId, today)
      : null;
    return NextResponse.json({
      items,
      period_month: periodMonth,
      monthly_totals: {
        income: active
          .filter((row) => row.type === "income")
          .reduce((sum, row) => sum + effectiveForRow(row), 0),
        expense: active
          .filter((row) => row.type === "expense")
          .reduce((sum, row) => sum + effectiveForRow(row), 0),
        giving: active
          .filter((row) => row.type === "giving")
          .reduce((sum, row) => sum + effectiveForRow(row), 0),
      },
      ...(summary && {
        monthly_total: summary.total,
        monthly_overhead: summary.overhead,
        monthly_pass_through: summary.passThrough,
        active_count: summary.count,
      }),
    });
  } catch (error) {
    return errorResponse(error, "Failed to fetch recurring money");
  }
}

export async function POST(request: NextRequest) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const body = await request.json();
    const row = await recurringMoneyService.create(workspaceId, {
      name: body.name,
      amount: body.amount,
      type: body.type,
      dayOfMonth: Object.hasOwn(body, "dayOfMonth") ? body.dayOfMonth : body.day_of_month,
      frequency: body.frequency,
      category: body.category,
      vendor: Object.hasOwn(body, "payee") ? body.payee : body.vendor,
      clientId: Object.hasOwn(body, "clientId") ? body.clientId : body.client_id,
      givingRecipientId: Object.hasOwn(body, "givingRecipientId")
        ? body.givingRecipientId
        : body.giving_recipient_id,
      givingDesignationId: Object.hasOwn(body, "givingDesignationId")
        ? body.givingDesignationId
        : body.giving_designation_id,
      rebillMode: Object.hasOwn(body, "rebillMode") ? body.rebillMode : body.rebill_mode,
      rebillAmount: Object.hasOwn(body, "rebillAmount")
        ? body.rebillAmount
        : body.rebill_amount,
      rebillVatMode: Object.hasOwn(body, "rebillVatMode") ? body.rebillVatMode : body.rebill_vat_mode,
      rebillVatRateBasisPoints: Object.hasOwn(body, "rebillVatRateBasisPoints")
        ? body.rebillVatRateBasisPoints
        : body.rebill_vat_rate_basis_points,
      startDate: Object.hasOwn(body, "startDate") ? body.startDate : body.start_date,
      endDate: Object.hasOwn(body, "endDate") ? body.endDate : body.end_date,
      notes: body.notes,
    });
    return NextResponse.json({ id: row.id }, { status: 201 });
  } catch (error) {
    if (error instanceof recurringMoneyService.RecurringMoneyShapeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return errorResponse(error, "Failed to create recurring money");
  }
}
