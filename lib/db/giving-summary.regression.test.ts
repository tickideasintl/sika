import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as annualSummary } from "@/app/api/giving-summary/route";
import { GET as commitments } from "@/app/api/giving-commitments/route";
import { GET as review } from "@/app/api/giving-document-review/route";
import { auth } from "@/lib/auth";
import { db } from "@/db/client";
import { users, workspaces } from "@/db/schema";
import * as givingRecipientsService from "./giving-recipients";
import { getAnnualSummary } from "./giving-summary";
import * as workspaceService from "./workspaces";
import * as transactionsService from "./transactions";

describe(
  "annual giving summary regression",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    it("groups only the selected workspace and year by recipient and designation", async () => {
      const userId = crypto.randomUUID();
      const workspaceId = crypto.randomUUID();
      const otherWorkspaceId = crypto.randomUUID();
      await db.insert(users).values({
        id: userId,
        name: "Giving summary test user",
        email: `giving-summary-${userId.slice(0, 8)}@example.com`,
      });
      await db.insert(workspaces).values([
        { id: workspaceId, userId, name: "Personal", type: "personal", currency: "GBP", isDefault: true },
        { id: otherWorkspaceId, userId, name: "Other", type: "personal", currency: "GBP", isDefault: false },
      ]);

      try {
        const recipient = await givingRecipientsService.createRecipient(workspaceId, {
          name: "Community Church",
        });
        const designation = await givingRecipientsService.createDesignation(
          workspaceId,
          { recipientId: recipient.id, name: "Building fund" },
        );
        for (const input of [
          { amount: 100, date: "2026-01-15", givingRecipientId: recipient.id, givingDesignationId: designation.id },
          { amount: 50, date: "2026-02-15", givingRecipientId: recipient.id, givingDesignationId: designation.id },
          { amount: 25, date: "2026-03-15", givingRecipientId: recipient.id },
          { amount: 10, date: "2026-04-15" },
        ]) {
          await transactionsService.create(workspaceId, {
            ...input,
            type: "giving",
            category: "Offering",
          });
        }
        await transactionsService.create(workspaceId, {
          amount: 500,
          date: "2025-12-31",
          type: "giving",
          category: "Offering",
        });
        await transactionsService.create(otherWorkspaceId, {
          amount: 600,
          date: "2026-06-01",
          type: "giving",
          category: "Offering",
        });
        await transactionsService.create(workspaceId, {
          amount: 700,
          date: "2026-07-01",
          type: "expense",
          category: "Food",
        });

        const summary = await getAnnualSummary(workspaceId, 2026);
        assert.equal(summary.startDate, "2026-01-01");
        assert.equal(summary.endDate, "2026-12-31");
        assert.equal(summary.giftCount, 4);
        assert.equal(summary.amount, 185);
        const attributed = summary.recipients.find((row) => row.recipientId === recipient.id);
        assert.equal(attributed?.giftCount, 3);
        assert.equal(attributed?.amount, 175);
        assert.deepEqual(
          attributed?.designations.map((row) => ({ name: row.designationName, count: row.giftCount, amount: row.amount })),
          [
            { name: "Building fund", count: 2, amount: 150 },
            { name: "General / undesignated", count: 1, amount: 25 },
          ],
        );
        const unassigned = summary.recipients.find((row) => row.recipientId === null);
        assert.equal(unassigned?.recipientName, "Unassigned recipient");
        assert.equal(unassigned?.amount, 10);
        assert.equal((await getAnnualSummary(workspaceId, 2024)).giftCount, 0);
        await assert.rejects(() => getAnnualSummary(workspaceId, 1899), /between 1900 and 9999/);
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });
  },
);

it("uses the saved February year for Giving and lets the viewer change dates", async (t) => {
  const userId = crypto.randomUUID();
  await db.insert(users).values({ id: userId, name: "Giving year", email: `${userId}@example.test` });
  t.after(async () => { await db.delete(users).where(eq(users.id, userId)); });
  const { id } = await workspaceService.create(userId, { name: "Studio", type: "business" });
  await workspaceService.update(userId, id, { yearEndMonth: 2 });
  for (const [date, amount] of [
    ["2026-02-28", 1], ["2026-03-01", 2], ["2027-02-28", 4],
    ["2027-03-01", 8], ["2028-02-29", 16], ["2028-03-01", 32],
  ] as const) {
    await transactionsService.create(id, { amount, date, type: "giving", category: "Offering" });
  }

  t.mock.method(createRequire(import.meta.url)("next/headers"), "headers",
    async () => new Headers({ "x-workspace-id": id }));
  t.mock.method(auth.api, "getSession", (async () => ({ user: { id: userId } })) as never);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-01T12:00:00Z") });
  const read = async (get: (request: NextRequest) => Promise<Response>, query = "") => {
    const response = await get(new NextRequest(`http://sika.test/api?${query}`));
    assert.equal(response.status, 200);
    return response.json();
  };

  assert.equal((await getAnnualSummary(id, 2027)).amount, 6);
  for (const get of [annualSummary, commitments, review]) {
    const current = await read(get);
    assert.equal(current.period_start, "2026-03-01");
    assert.equal(current.period_end, "2027-02-28");
    const leap = await read(get, "today=2027-03-01&yearEndMonth=12&year_end_month=12");
    assert.equal(leap.period_start, "2027-03-01");
    assert.equal(leap.period_end, "2028-02-29");
  }
  const current = await read(annualSummary);
  assert.equal(current.year, 2027);
  assert.equal(current.gift_count, 2);
  assert.equal(current.amount, 6);
  assert.equal((await read(commitments)).income_context.giving, 6);
  assert.equal((await read(review)).total, 2);
  const leap = await read(annualSummary, "year=2028");
  assert.equal(leap.amount, 24);
  assert.equal(leap.gift_count, 2);
  const custom = "startDate=2026-02-28&endDate=2026-02-28";
  assert.equal((await read(commitments, custom)).income_context.giving, 1);
  assert.equal((await read(review, custom)).total, 1);

  for (const get of [commitments, review]) {
    assert.equal((await read(get, "startDate=2026-11-01")).period_end, "2027-02-28");
    assert.equal((await read(get, "endDate=2026-11-01")).period_start, "2026-03-01");
  }

  await workspaceService.update(userId, id, { yearEndMonth: 12 });
  for (const get of [annualSummary, commitments, review]) {
    const calendar = await read(get);
    assert.equal(calendar.period_start, "2026-01-01");
    assert.equal(calendar.period_end, "2026-12-31");
  }
  assert.equal((await read(annualSummary)).amount, 3);
});
