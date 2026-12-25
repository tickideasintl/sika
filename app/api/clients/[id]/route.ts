import { fromMinorUnits, toMinorUnits } from "@sika/core/money";
import { db } from "@/db/client";
import { requireAuthWithWorkspace } from "@/lib/auth-server";
import * as clientsService from "@/lib/db/clients";
import * as outgoingsService from "@/lib/db/recurring-outgoings";
import { isAllForClient, partReader } from "@/lib/db/payment-parts";
import * as projectsService from "@/lib/db/projects";
import * as transactionsService from "@/lib/db/transactions";
import { errorResponse } from "@/lib/api-errors";
import { getCurrentUtcDate } from "@/lib/outgoings-date";
import { expectedPerCycle, isPassThrough, type RebillMode, sumCredits } from "@/lib/rebill";
import { resolveEffectiveAmount } from "@/lib/recurring-schedule";
import { NextRequest, NextResponse } from "next/server";
import { toClient } from "../route";

const DUPLICATE_NAME = "A client with that name already exists in this workspace";

/** How many attributed transactions the detail page renders. */
const ACTIVITY_LIMIT = 50;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace("viewer");
    const { id } = await params;

    const client = await clientsService.getWithRollup(workspaceId, id);
    const credits = await clientsService.listCredits(workspaceId, id);
    const outgoings = await outgoingsService.list(workspaceId, undefined, "expense");
    const projects = await projectsService.list(workspaceId);
    const activity = await transactionsService.list(workspaceId, { clientId: id });
    const partsOf = await partReader(db, workspaceId);
    const clientOutgoings = outgoings.filter((row) => row.clientId === id);
    const amountChangesBySchedule = await outgoingsService.loadAmountChangesBySchedule(
      workspaceId,
      clientOutgoings.map((row) => row.id),
    );
    const clientProjects = projects.filter((project) => project.client_id === id);
    const projectIds = new Set(clientProjects.map((project) => project.id));
    const today = getCurrentUtcDate();

    const services = clientOutgoings.map((row) => {
      const mode = row.rebillMode as RebillMode;
      const rebillAmount = row.rebillAmount === null ? null : Number(row.rebillAmount);
      const effectiveAmount = resolveEffectiveAmount(
        Number(row.amount),
        amountChangesBySchedule.get(row.id) ?? [],
        today,
      );
      return {
        id: row.id,
        name: row.name,
        amount: effectiveAmount,
        day_of_month: row.dayOfMonth,
        frequency: row.frequency,
        category: row.category,
        vendor: row.vendor,
        rebill_mode: mode,
        rebill_amount: rebillAmount,
        rebill_vat_mode: row.rebillVatMode,
        rebill_vat_rate_basis_points: row.rebillVatRateBasisPoints,
        expected_per_cycle: expectedPerCycle(mode, effectiveAmount, rebillAmount, {
          vatMode: row.rebillVatMode,
          vatRateBasisPoints: row.rebillVatRateBasisPoints,
        }),
        is_pass_through: isPassThrough(mode),
        is_active: row.isActive,
      };
    });

    return NextResponse.json({
      client: toClient(client),
      services,
      credits: credits.map((credit) => ({
        id: credit.id,
        number: credit.number,
        invoice_number: credit.invoiceNumber,
        date: credit.date,
        amount: credit.amount,
        billed_costs_amount: credit.billedCosts,
        refunded: fromMinorUnits(credit.refunds.reduce((sum, { amount }) => sum + toMinorUnits(amount), 0)),
        refunded_billed_costs: sumCredits([credit]).refunded,
      })),
      projects: clientProjects.map(projectsService.summarise),
      // The rollup figures above come from the full set; only the visible list
      // is capped, and the count below lets the page say so rather than
      // silently showing a partial history.
      activity: activity.slice(0, ACTIVITY_LIMIT).map((row) => {
        const parts = partsOf(row);
        // The rest of the payment is for something else.
        const amount = parts.find(({ place }) => place.clientId === id)?.amount ?? Number(row.amount);
        return {
          id: row.id,
          amount,
          whole_amount: isAllForClient(parts, id, projectIds) ? Number(row.amount) : amount,
          date: row.date,
          type: row.type,
          is_refund: row.isRefund,
          category: row.category,
          notes: row.notes,
        };
      }),
      activity_total: activity.length,
    });
  } catch (error) {
    return errorResponse(error, "Failed to fetch client");
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;
    const body = await request.json();

    // Presence, not truthiness: `null` is how the client clears a field, and
    // `??` would read that as "absent" and silently drop the edit.
    const pick = (camel: string, snake: string) =>
      camel in body ? body[camel] : snake in body ? body[snake] : undefined;

    const contactEmail = pick("contactEmail", "contact_email");
    const isActive = pick("isActive", "is_active");

    await clientsService.update(workspaceId, id, {
      ...(body.name !== undefined && { name: body.name }),
      ...(contactEmail !== undefined && { contactEmail }),
      ...(body.notes !== undefined && { notes: body.notes }),
      ...(isActive !== undefined && { isActive }),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to update client", DUPLICATE_NAME);
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { workspaceId } = await requireAuthWithWorkspace();
    const { id } = await params;

    await clientsService.remove(workspaceId, id);

    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error, "Failed to delete client");
  }
}
