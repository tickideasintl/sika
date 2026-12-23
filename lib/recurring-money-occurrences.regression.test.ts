import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { clients, users, workspaces } from "@/db/schema";
import * as clientsService from "@/lib/db/clients";
import * as recurringMoneyService from "@/lib/db/recurring-outgoings";
import * as transactionsService from "@/lib/db/transactions";
import {
  createRecurringMoneyOccurrences,
  fixedClock,
  recurringMoneyOccurrenceId,
  type ValidatedImportCandidate,
} from "@/lib/recurring-money-occurrences";

const occurrences = createRecurringMoneyOccurrences(
  fixedClock("2028-04-10T12:00:00.000Z"),
);

async function fixture(name: string) {
  const userId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    name,
    email: `${name.toLowerCase().replaceAll(" ", "-")}-${userId.slice(0, 8)}@example.com`,
  });
  await db.insert(workspaces).values({
    id: workspaceId,
    userId,
    name: "Personal",
    type: "personal",
    currency: "GBP",
    isDefault: true,
  });
  return { userId, workspaceId };
}

function candidate(
  fingerprint: string,
  lineNumber: number,
  amount: number,
  date: string,
  payee: string,
): ValidatedImportCandidate {
  return {
    fingerprint,
    lineNumber,
    amount,
    date,
    type: "expense",
    category: "Uncategorized",
    payee,
    notes: null,
    tags: [],
  };
}

describe(
  "Recurring money occurrence lifecycle",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    it("keeps reads side-effect free and freezes a recorded occurrence", async () => {
      const { userId, workspaceId } = await fixture("Occurrence projection user");
      try {
        const clientId = crypto.randomUUID();
        await db.insert(clients).values({
          id: clientId,
          userId,
          workspaceId,
          name: "Property client",
        });
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Electricity",
          amount: 100,
          type: "expense",
          dayOfMonth: 30,
          category: "Utilities",
          vendor: "Power Company",
          clientId,
          rebillMode: "fixed",
          rebillAmount: 110,
        });
        const id = recurringMoneyOccurrenceId(schedule.id, "2028-04-01");

        const current = await occurrences.month(workspaceId, "2028-04-01");
        const projected = current.occurrences.find((row) => row.id === id);
        assert.equal(projected?.state, "projected");
        assert.equal(projected?.dueDate, "2028-04-30");
        assert.equal(
          (await occurrences.month(workspaceId, "2028-04-01")).occurrences[0].state,
          "projected",
          "month reads must not record projected occurrences",
        );
        assert.equal(
          (await occurrences.month(workspaceId, "2028-03-01")).occurrences.length,
          0,
          "past months must not invent occurrences from today's schedule",
        );
        const rollover = createRecurringMoneyOccurrences(fixedClock("2028-04-01T00:30:00Z"));
        assert.equal((await rollover.month(workspaceId, "2028-03-01")).occurrences.length, 0);
        assert.equal(
          (await rollover.month(workspaceId, "2028-03-01", "2028-03-31")).occurrences[0]?.state,
          "projected",
          "March is still current west of UTC when the UTC clock rolls into April",
        );
        assert.equal((await rollover.month(workspaceId, "2028-02-01", "2028-03-31")).occurrences.length, 0);
        const eastward = createRecurringMoneyOccurrences(fixedClock("2028-03-31T12:30:00Z"));
        assert.equal((await eastward.month(workspaceId, "2028-03-01", "2028-04-01")).occurrences.length, 0);
        await assert.rejects(
          () =>
            occurrences.revise(workspaceId, {
              occurrenceId: recurringMoneyOccurrenceId(schedule.id, "2028-03-01"),
              expectedAmount: 100,
            }),
          /must already be recorded/,
        );

        const recorded = await occurrences.revise(workspaceId, {
          occurrenceId: id,
          expectedAmount: 120,
        });
        assert.equal(recorded.state, "recorded");
        assert.equal(recorded.expectedAmount, 120);

        await recurringMoneyService.update(workspaceId, schedule.id, {
          name: "Renamed electricity",
          amount: 150,
          dayOfMonth: 5,
          rebillAmount: 175,
        });
        const frozen = (await occurrences.month(workspaceId, "2028-04-01")).occurrences[0];
        assert.equal(frozen.name, "Electricity");
        assert.equal(frozen.expectedAmount, 120);
        assert.equal(frozen.dueDate, "2028-04-30");
        assert.equal(frozen.rebillAmount, 110);

        const future = (await occurrences.month(workspaceId, "2028-05-01")).occurrences[0];
        assert.equal(future.state, "projected");
        assert.equal(future.name, "Renamed electricity");
        assert.equal(future.expectedAmount, 150);
        assert.equal(future.dueDate, "2028-05-05");
        assert.equal(future.rebillAmount, 175);

        await recurringMoneyService.update(workspaceId, schedule.id, { isActive: false });
        assert.equal((await occurrences.month(workspaceId, "2028-06-01")).occurrences.length, 0);
        await assert.rejects(
          () =>
            occurrences.revise(workspaceId, {
              occurrenceId: recurringMoneyOccurrenceId(schedule.id, "2028-06-01"),
              expectedAmount: 160,
            }),
          /Inactive or missing Recurring money/,
        );
        await assert.rejects(
          () => recurringMoneyService.remove(workspaceId, schedule.id),
          /recorded occurrences/,
        );
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("dates early and late outgoing payments to the scheduled occurrence and can undo them", async () => {
      const { userId, workspaceId } = await fixture("Scheduled outgoing payment user");
      try {
        for (const { dayOfMonth, dueDate } of [
          { dayOfMonth: 1, dueDate: "2028-04-01" },
          { dayOfMonth: 31, dueDate: "2028-04-30" },
        ]) {
          const schedule = await recurringMoneyService.create(workspaceId, {
            name: `Bill due on day ${dayOfMonth}`,
            amount: 100,
            type: "expense",
            dayOfMonth,
          });
          const occurrenceId = recurringMoneyOccurrenceId(schedule.id, "2028-04-01");
          const paid = await occurrences.settle(workspaceId, { action: "mark-paid", occurrenceId });
          const transaction = await transactionsService.getById(workspaceId, paid.transactionId);
          assert.equal(transaction?.date, dueDate);
          assert.equal(paid.occurrence.status, "settled");
          assert.equal(paid.occurrence.outstandingAmount, 0);

          const undone = await occurrences.settle(workspaceId, {
            action: "unmatch",
            occurrenceId,
            transactionId: paid.transactionId,
          });
          assert.equal(await transactionsService.getById(workspaceId, paid.transactionId), null);
          assert.equal(undone.occurrence.status, "unsettled");
          assert.equal(undone.occurrence.outstandingAmount, 100);
          assert.equal(undone.occurrence.dueDate, dueDate);
        }
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("owns settlement invariants and preserves external Transactions", async () => {
      const { userId, workspaceId } = await fixture("Occurrence settlement user");
      const otherWorkspaceId = crypto.randomUUID();
      try {
        await db.insert(workspaces).values({
          id: otherWorkspaceId,
          userId,
          name: "Other books",
          type: "personal",
          currency: "GBP",
          isDefault: false,
        });
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Rent",
          amount: 100,
          type: "expense",
          dayOfMonth: 1,
          category: "Housing",
          vendor: "Landlord",
        });
        const occurrenceId = recurringMoneyOccurrenceId(schedule.id, "2028-04-01");
        assert.equal((await occurrences.month(otherWorkspaceId, "2028-04-01")).occurrences.length, 0);
        await assert.rejects(
          () =>
            occurrences.settle(otherWorkspaceId, {
              action: "mark-paid",
              occurrenceId,
              paidAt: "2028-04-01",
            }),
          /missing Recurring money/,
        );
        const external = await transactionsService.create(workspaceId, {
          amount: 40,
          date: "2028-04-01",
          type: "expense",
          category: "Housing",
          payee: "Landlord",
        });

        const partial = await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId,
          transactionId: external.id,
        });
        assert.equal(partial.occurrence.status, "partial");
        assert.equal(partial.occurrence.settlements[0].provenance, "externally-created");

        await transactionsService.update(workspaceId, external.id, {
          amount: 50,
          date: "2028-04-20",
        });
        assert.equal(
          (await occurrences.month(workspaceId, "2028-04-01")).occurrences[0].recordedAmount,
          50,
          "amount and date corrections must remain matched",
        );
        await assert.rejects(
          () => transactionsService.update(workspaceId, external.id, { type: "income" }),
          /Unmatch this Transaction/,
        );

        const paid = await occurrences.settle(workspaceId, {
          action: "mark-paid",
          occurrenceId,
          paidAt: "2028-04-21",
        });
        assert.equal(paid.occurrence.status, "settled");
        assert.equal(paid.occurrence.recordedAmount, 100);
        const owned = paid.occurrence.settlements.find(
          (settlement) => settlement.provenance === "lifecycle-created",
        );
        assert.equal(owned?.amount, 50, "mark paid must create only the outstanding amount");
        assert.equal(owned?.date, "2028-04-21", "an explicit payment date overrides the due date");

        await occurrences.settle(workspaceId, {
          action: "unmatch",
          occurrenceId,
          transactionId: owned?.transactionId ?? "",
        });
        assert.equal(await transactionsService.getById(workspaceId, owned?.transactionId ?? ""), null);
        assert.ok(await transactionsService.getById(workspaceId, external.id));

        const overpayment = await transactionsService.create(workspaceId, {
          amount: 100,
          date: "2028-04-22",
          type: "expense",
          category: "Housing",
        });
        const overpaid = await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId,
          transactionId: overpayment.id,
        });
        assert.equal(overpaid.occurrence.status, "overpaid");
        assert.equal(overpaid.occurrence.overpaidAmount, 50);
        await assert.rejects(
          () => recurringMoneyService.remove(otherWorkspaceId, schedule.id),
          /not found or unauthorized/,
        );
        await occurrences.settle(workspaceId, {
          action: "unmatch",
          occurrenceId,
          transactionId: overpayment.id,
        });
        assert.ok(
          await transactionsService.getById(workspaceId, overpayment.id),
          "unmatching must preserve an externally created Transaction",
        );
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("previews imports without writes and commits matches atomically", async () => {
      const { userId, workspaceId } = await fixture("Occurrence import user");
      try {
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Broadband",
          amount: 100,
          type: "expense",
          dayOfMonth: 15,
          category: "Utilities",
          vendor: "Example Telecom",
        });
        const matched = candidate(
          "matched-fingerprint",
          2,
          100,
          "2028-04-15",
          "Example Telecom Ltd",
        );
        const unmatched = candidate(
          "unmatched-fingerprint",
          3,
          25,
          "2028-04-18",
          "Corner Shop",
        );

        const preview = await occurrences.importTransactions(workspaceId, {
          mode: "preview",
          accountId: null,
          candidates: [matched, unmatched],
        });
        assert.deepEqual(preview.matchedLineNumbers, [2]);
        assert.equal(
          (await occurrences.month(workspaceId, "2028-04-01")).occurrences[0].state,
          "projected",
        );
        assert.equal((await transactionsService.list(workspaceId)).length, 0);

        const committed = await occurrences.importTransactions(workspaceId, {
          mode: "commit",
          accountId: null,
          candidates: [matched, unmatched],
        });
        assert.equal(committed.importedIds.length, 2);
        assert.deepEqual(committed.matchedLineNumbers, [2]);
        const occurrence = (await occurrences.month(workspaceId, "2028-04-01")).occurrences.find(
          (row) => row.recurringMoneyId === schedule.id,
        );
        assert.equal(occurrence?.state, "recorded");
        assert.equal(occurrence?.status, "settled");
        assert.equal(occurrence?.settlements[0].provenance, "externally-created");
        const importedRows = await transactionsService.list(workspaceId);
        assert.equal(
          importedRows.find((row) => row.importFingerprint === matched.fingerprint)?.needsReview,
          false,
        );
        assert.equal(
          importedRows.find((row) => row.importFingerprint === unmatched.fingerprint)?.needsReview,
          true,
        );

        const repeat = await occurrences.importTransactions(workspaceId, {
          mode: "commit",
          accountId: null,
          candidates: [matched, unmatched],
        });
        assert.equal(repeat.importedIds.length, 0);
        assert.deepEqual(repeat.duplicateLineNumbers, [2, 3]);
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("serializes concurrent import allocation through the occurrence", async () => {
      const { userId, workspaceId } = await fixture("Occurrence concurrency user");
      try {
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Contract instalment",
          amount: 100,
          type: "expense",
          dayOfMonth: 15,
          category: "Professional services",
          vendor: "Example Supplier",
        });
        const first = candidate("concurrent-a", 2, 60, "2028-04-15", "Example Supplier");
        const second = candidate("concurrent-b", 3, 60, "2028-04-15", "Example Supplier");

        const results = await Promise.all([
          occurrences.importTransactions(workspaceId, {
            mode: "commit",
            accountId: null,
            candidates: [first],
          }),
          occurrences.importTransactions(workspaceId, {
            mode: "commit",
            accountId: null,
            candidates: [second],
          }),
        ]);
        assert.equal(
          results.reduce((sum, result) => sum + result.matchedLineNumbers.length, 0),
          1,
        );
        const occurrence = (await occurrences.month(workspaceId, "2028-04-01")).occurrences.find(
          (row) => row.recurringMoneyId === schedule.id,
        );
        assert.equal(occurrence?.recordedAmount, 60);
        assert.equal(occurrence?.status, "partial");
        assert.equal(
          (await transactionsService.list(workspaceId)).filter((row) => row.needsReview).length,
          1,
          "the losing concurrent row must remain imported but unlinked for review",
        );
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("respects startDate and endDate bounds while keeping already-recorded occurrences", async () => {
      const { userId, workspaceId } = await fixture("Bounds user");
      try {
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Gym Membership",
          amount: 45,
          dayOfMonth: 10,
          category: "Memberships",
          startDate: "2028-06-01",
          endDate: "2028-07-31",
        });

        const may = await occurrences.month(workspaceId, "2028-05-01");
        assert.equal(
          may.occurrences.some((row) => row.recurringMoneyId === schedule.id),
          false,
          "must not project before startDate",
        );

        const june = await occurrences.month(workspaceId, "2028-06-01");
        assert.equal(
          june.occurrences.some((row) => row.recurringMoneyId === schedule.id),
          true,
          "must project within startDate..endDate",
        );

        const july = await occurrences.month(workspaceId, "2028-07-01");
        const julyOcc = july.occurrences.find((row) => row.recurringMoneyId === schedule.id);
        assert.ok(julyOcc, "must project in the end month when due date <= endDate");
        await occurrences.settle(workspaceId, {
          action: "mark-paid",
          occurrenceId: julyOcc.id,
          paidAt: "2028-07-10",
        });

        const august = await occurrences.month(workspaceId, "2028-08-01");
        assert.equal(
          august.occurrences.some((row) => row.recurringMoneyId === schedule.id),
          false,
          "must not project after endDate",
        );

        // Even if the schedule is ended earlier afterward, the recorded July occurrence remains.
        await recurringMoneyService.update(workspaceId, schedule.id, {
          endDate: "2028-06-30",
          isActive: false,
        });
        const julyAfterEnd = await occurrences.month(workspaceId, "2028-07-01");
        const recordedJuly = julyAfterEnd.occurrences.find(
          (row) => row.recurringMoneyId === schedule.id,
        );
        assert.equal(recordedJuly?.state, "recorded");
        assert.equal(recordedJuly?.status, "settled");
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("applies effective-dated amount changes to future projections without mutating past recorded occurrences", async () => {
      const { userId, workspaceId } = await fixture("Amount changes user");
      try {
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Broadband",
          amount: 40,
          dayOfMonth: 12,
          category: "Phone & Internet",
          startDate: "2028-04-01",
        });

        // Settle April at the original £40 rate.
        const april = await occurrences.month(workspaceId, "2028-04-01");
        const aprilOcc = april.occurrences.find((row) => row.recurringMoneyId === schedule.id);
        assert.equal(aprilOcc?.expectedAmount, 40);
        await occurrences.settle(workspaceId, {
          action: "mark-paid",
          occurrenceId: aprilOcc!.id,
          paidAt: "2028-04-12",
        });

        // Schedule a rate increase to £52 starting 2028-06-01.
        const recorded = await recurringMoneyService.recordAmountChange(
          workspaceId,
          schedule.id,
          { amount: 52, effectiveFrom: "2028-06-01", note: "Annual price rise" },
          "2028-04-15",
        );
        assert.equal(recorded.effectiveAmount, 40);

        const may = await occurrences.month(workspaceId, "2028-05-01");
        assert.equal(
          may.occurrences.find((row) => row.recurringMoneyId === schedule.id)?.expectedAmount,
          40,
        );

        const june = await occurrences.month(workspaceId, "2028-06-01");
        assert.equal(
          june.occurrences.find((row) => row.recurringMoneyId === schedule.id)?.expectedAmount,
          52,
        );

        // Past recorded April occurrence remains frozen at £40.
        const aprilAfter = await occurrences.month(workspaceId, "2028-04-01");
        assert.equal(
          aprilAfter.occurrences.find((row) => row.recurringMoneyId === schedule.id)?.expectedAmount,
          40,
        );

        // Updating the same effectiveFrom date upserts the change, and deleting restores £40.
        await recurringMoneyService.recordAmountChange(
          workspaceId,
          schedule.id,
          { amount: 55, effectiveFrom: "2028-06-01", note: "Updated rise" },
          "2028-06-15",
        );
        const juneUpdated = await occurrences.month(workspaceId, "2028-06-01");
        assert.equal(
          juneUpdated.occurrences.find((row) => row.recurringMoneyId === schedule.id)
            ?.expectedAmount,
          55,
        );

        const changes = await recurringMoneyService.listAmountChanges(workspaceId, schedule.id);
        const juneChange = changes.find((c) => c.effectiveFrom === "2028-06-01");
        assert.ok(juneChange);
        await recurringMoneyService.deleteAmountChange(
          workspaceId,
          schedule.id,
          juneChange.id,
          "2028-06-15",
        );
        const juneRestored = await occurrences.month(workspaceId, "2028-06-01");
        assert.equal(
          juneRestored.occurrences.find((row) => row.recurringMoneyId === schedule.id)
            ?.expectedAmount,
          40,
        );
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });

    it("backfills recorded occurrences on rebill mode change and counts tagged expenses at cost", async () => {
      const { userId, workspaceId } = await fixture("Client recovery backfill user");
      try {
        const client = await clientsService.create(workspaceId, {
          name: "Emmanuel",
        });
        const schedule = await recurringMoneyService.create(workspaceId, {
          name: "Car finance",
          amount: 402.3,
          type: "expense",
          dayOfMonth: 1,
          category: "Transport",
          vendor: "NORTHRIDG",
          rebillMode: "none",
        });

        await occurrences.settle(workspaceId, {
          action: "mark-paid",
          occurrenceId: recurringMoneyOccurrenceId(schedule.id, "2028-04-01"),
          paidAt: "2028-04-01",
        });

        await recurringMoneyService.update(workspaceId, schedule.id, {
          clientId: client.id,
          rebillMode: "at_cost",
        });

        await transactionsService.create(workspaceId, {
          amount: 276.94,
          date: "2028-04-14",
          type: "expense",
          category: "Transport",
          clientId: client.id,
          notes: "Standalone van payment",
        });

        await transactionsService.create(workspaceId, {
          amount: 300,
          date: "2028-04-20",
          type: "income",
          category: "Reimbursement",
          clientId: client.id,
          notes: "Partial transfer",
        });

        const rollup = await clientsService.getWithRollup(workspaceId, client.id);
        assert.equal(rollup.fronted, 679.24);
        assert.equal(rollup.received, 300);
        assert.equal(rollup.expectedRecovery, 679.24);
        assert.equal(rollup.notYetRecovered, 379.24);

        // Detaching the recurring schedule back to "My own cost" must exclude
        // its settled transaction from the former client's recovery rollup
        // without overwriting person tags saved directly on transactions.
        const settledTx = await transactionsService.create(workspaceId, {
          amount: 50,
          date: "2028-05-01",
          type: "expense",
          category: "Software",
          clientId: client.id,
          notes: "Manually tagged settled payment",
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: recurringMoneyOccurrenceId(schedule.id, "2028-05-01"),
          transactionId: settledTx.id,
        });
        await recurringMoneyService.update(workspaceId, schedule.id, {
          clientId: null,
          rebillMode: "none",
        });
        const afterDetach = await clientsService.getWithRollup(workspaceId, client.id);
        assert.equal(afterDetach.fronted, 276.94);
        assert.equal(afterDetach.expectedRecovery, 276.94);
        assert.equal(afterDetach.notYetRecovered, 0);
        const reloadedSettledTx = await transactionsService.getById(workspaceId, settledTx.id);
        assert.equal(reloadedSettledTx?.clientId, client.id);

        // A split-settled occurrence switched to fixed pricing must count its
        // fixed rebill charge once per occurrence, not once per settlement row.
        const splitSchedule = await recurringMoneyService.create(workspaceId, {
          name: "Split hosting",
          amount: 100,
          type: "expense",
          dayOfMonth: 10,
          category: "Software",
          rebillMode: "none",
        });
        const splitOccurrenceId = recurringMoneyOccurrenceId(splitSchedule.id, "2028-04-01");
        const part1 = await transactionsService.create(workspaceId, {
          amount: 40,
          date: "2028-04-10",
          type: "expense",
          category: "Software",
        });
        const part2 = await transactionsService.create(workspaceId, {
          amount: 60,
          date: "2028-04-11",
          type: "expense",
          category: "Software",
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: splitOccurrenceId,
          transactionId: part1.id,
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: splitOccurrenceId,
          transactionId: part2.id,
        });
        await recurringMoneyService.update(workspaceId, splitSchedule.id, {
          clientId: client.id,
          rebillMode: "fixed",
          rebillAmount: 120,
        });
        const afterFixed = await clientsService.getWithRollup(workspaceId, client.id);
        assert.equal(afterFixed.fronted, 376.94);
        assert.equal(afterFixed.expectedRecovery, 396.94);
        assert.equal(afterFixed.notYetRecovered, 96.94);

        // Income tagged to a client must still count toward Received even when
        // it settles a recurring income occurrence (which cannot carry a clientId).
        const incomeSchedule = await recurringMoneyService.create(workspaceId, {
          name: "Monthly repayment",
          amount: 50,
          type: "income",
          dayOfMonth: 20,
          category: "Freelance",
        });
        const recurringRepayment = await transactionsService.create(workspaceId, {
          amount: 50,
          date: "2028-04-20",
          type: "income",
          category: "Freelance",
          clientId: client.id,
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: recurringMoneyOccurrenceId(incomeSchedule.id, "2028-04-01"),
          transactionId: recurringRepayment.id,
        });
        const afterRecurringIncome = await clientsService.getWithRollup(workspaceId, client.id);
        assert.equal(afterRecurringIncome.received, 350);
        assert.equal(afterRecurringIncome.notYetRecovered, 46.94);

        // Statement data must reconcile penny-for-penny with getWithRollup.
        const statement = await clientsService.getStatementData(workspaceId, client.id);
        assert.equal(statement.totalFronted, afterRecurringIncome.fronted);
        assert.equal(statement.totalExpected, afterRecurringIncome.expectedRecovery);
        assert.equal(statement.totalReceived, afterRecurringIncome.received);
        assert.equal(statement.outstanding, afterRecurringIncome.notYetRecovered);
        assert.equal(statement.closingBalance, 46.94);

        // Split at_cost installments straddling a statement date boundary must
        // keep their individual transaction dates so the earlier installment
        // carries into openingBalance instead of shifting to the later period.
        const straddleSchedule = await recurringMoneyService.create(workspaceId, {
          name: "Split at-cost",
          amount: 100,
          type: "expense",
          dayOfMonth: 28,
          category: "Software",
          clientId: client.id,
          rebillMode: "at_cost",
        });
        const straddleOccId = recurringMoneyOccurrenceId(straddleSchedule.id, "2028-06-01");
        const junePart = await transactionsService.create(workspaceId, {
          amount: 40,
          date: "2028-06-30",
          type: "expense",
          category: "Software",
        });
        const julyPart = await transactionsService.create(workspaceId, {
          amount: 60,
          date: "2028-07-02",
          type: "expense",
          category: "Software",
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: straddleOccId,
          transactionId: junePart.id,
        });
        await occurrences.settle(workspaceId, {
          action: "match",
          occurrenceId: straddleOccId,
          transactionId: julyPart.id,
        });
        const julyStatement = await clientsService.getStatementData(workspaceId, client.id, {
          from: "2028-07-01",
          to: "2028-07-31",
        });
        assert.equal(julyStatement.openingBalance, 86.94);
        assert.equal(julyStatement.totalExpected, 60);
        assert.equal(julyStatement.closingBalance, 146.94);
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });
  },
);
