import { and, asc, count, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { givingDesignations, givingRecipients, transactions } from "@/db/schema";
import { getGivingYear } from "./giving-year";
import { workspaceIdSchema } from "./validation";

export async function getAnnualSummary(workspaceId: string, year?: number, today?: string) {
  workspaceIdSchema.parse(workspaceId);
  if (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 9999)) {
    throw new Error("Year must be a whole number between 1900 and 9999");
  }

  const { startDate, endDate } = await getGivingYear(workspaceId, { year, today });
  const rows = await db
    .select({
      recipientId: transactions.givingRecipientId,
      recipientName: givingRecipients.name,
      designationId: transactions.givingDesignationId,
      designationName: givingDesignations.name,
      giftCount: count(),
      amount: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
    })
    .from(transactions)
    .leftJoin(givingRecipients, eq(transactions.givingRecipientId, givingRecipients.id))
    .leftJoin(givingDesignations, eq(transactions.givingDesignationId, givingDesignations.id))
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.type, "giving"),
        gte(transactions.date, startDate),
        lte(transactions.date, endDate),
      ),
    )
    .groupBy(
      transactions.givingRecipientId,
      givingRecipients.name,
      transactions.givingDesignationId,
      givingDesignations.name,
    )
    .orderBy(asc(givingRecipients.name), asc(givingDesignations.name));

  const recipients = new Map<
    string,
    {
      recipientId: string | null;
      recipientName: string;
      giftCount: number;
      amount: number;
      designations: Array<{
        designationId: string | null;
        designationName: string;
        giftCount: number;
        amount: number;
      }>;
    }
  >();

  for (const row of rows) {
    const recipientKey = row.recipientId ?? "unassigned";
    const recipient = recipients.get(recipientKey) ?? {
      recipientId: row.recipientId,
      recipientName: row.recipientName ?? "Unassigned recipient",
      giftCount: 0,
      amount: 0,
      designations: [],
    };
    const amount = Number(row.amount);
    recipient.giftCount += row.giftCount;
    recipient.amount += amount;
    recipient.designations.push({
      designationId: row.designationId,
      designationName: row.designationName ?? (row.recipientId ? "General / undesignated" : "Unassigned"),
      giftCount: row.giftCount,
      amount,
    });
    recipients.set(recipientKey, recipient);
  }

  const recipientRows = [...recipients.values()].map((recipient) => ({
    ...recipient,
    amount: Math.round((recipient.amount + Number.EPSILON) * 100) / 100,
  }));
  return {
    year: Number(endDate.slice(0, 4)),
    startDate,
    endDate,
    giftCount: recipientRows.reduce((sum, row) => sum + row.giftCount, 0),
    amount:
      Math.round(
        (recipientRows.reduce((sum, row) => sum + row.amount, 0) + Number.EPSILON) * 100,
      ) / 100,
    recipients: recipientRows,
  };
}
