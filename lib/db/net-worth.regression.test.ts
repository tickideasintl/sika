import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { users, workspaces } from "@/db/schema";
import * as debtsService from "./debts-credits";
import * as accountsService from "./financial-accounts";
import { addUtcDays, formatUtcDate } from "./helpers";
import { getNetWorthSummary } from "./net-worth";
import * as ledger from "./transactions";
import { getVatPosition, updateVatSettings } from "./vat";
import * as workspacesService from "./workspaces";

describe(
  "net worth debt-account links",
  { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" },
  () => {
    it("counts a linked liability once and preserves unlinked and archived debt balances", async () => {
      const userId = crypto.randomUUID();
      const workspaceId = crypto.randomUUID();
      const otherWorkspaceId = crypto.randomUUID();
      await db.insert(users).values({
        id: userId,
        name: "Net worth test user",
        email: `net-worth-${userId.slice(0, 8)}@example.com`,
      });
      await db.insert(workspaces).values([
        {
          id: workspaceId,
          userId,
          name: "Net worth workspace",
          type: "personal",
          currency: "GBP",
          isDefault: true,
        },
        {
          id: otherWorkspaceId,
          userId,
          name: "Other net worth workspace",
          type: "business",
          currency: "GBP",
          isDefault: false,
        },
      ]);

      try {
        const cardAccount = await accountsService.create(workspaceId, {
          name: "Card liability",
          accountClass: "liability",
          accountType: "credit_card",
          currency: "GBP",
          openingBalance: 500,
          openingDate: "2026-01-01",
        });
        const bankAccount = await accountsService.create(workspaceId, {
          name: "Current account",
          accountClass: "asset",
          accountType: "checking",
          currency: "GBP",
          openingBalance: 0,
          openingDate: "2026-01-01",
        });
        const otherWorkspaceAccount = await accountsService.create(otherWorkspaceId, {
          name: "Other workspace card",
          accountClass: "liability",
          accountType: "credit_card",
          currency: "GBP",
          openingBalance: 100,
          openingDate: "2026-01-01",
        });

        await assert.rejects(
          debtsService.create(workspaceId, {
            name: "Invalid asset link",
            debtType: "overdraft",
            financialAccountId: bankAccount.id,
            currentBalance: 50,
          }),
          /Only liability accounts can be linked/,
        );
        await assert.rejects(
          debtsService.create(workspaceId, {
            name: "Invalid workspace link",
            debtType: "credit_card",
            financialAccountId: otherWorkspaceAccount.id,
            currentBalance: 100,
          }),
          /Financial account not found in this workspace/,
        );

        await debtsService.create(workspaceId, {
          name: "Linked card",
          debtType: "credit_card",
          financialAccountId: cardAccount.id,
          currentBalance: 500,
        });
        await assert.rejects(
          debtsService.create(workspaceId, {
            name: "Duplicate card link",
            debtType: "credit_card",
            financialAccountId: cardAccount.id,
            currentBalance: 500,
          }),
          /already linked to another debt/,
        );
        await debtsService.create(workspaceId, {
          name: "Unlinked loan",
          debtType: "loan",
          currentBalance: 200,
        });

        const linked = await getNetWorthSummary(workspaceId);
        assert.equal(linked.accountLiabilities, 500);
        assert.equal(linked.debtsOwed, 200);
        assert.equal(linked.liabilities, 700, "the linked £500 balance must be counted once");

        await accountsService.update(workspaceId, cardAccount.id, { isActive: false });
        const archived = await getNetWorthSummary(workspaceId);
        assert.equal(archived.accountLiabilities, 0);
        assert.equal(archived.debtsOwed, 700);
        assert.equal(
          archived.liabilities,
          700,
          "archiving the account must fall back to the linked debt balance",
        );
      } finally {
        await db.delete(users).where(eq(users.id, userId));
      }
    });
  },
);

describe("VAT in net worth", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  const START = "2026-07-01";
  const userId = crypto.randomUUID();

  before(async () => {
    await db.insert(users).values({ id: userId, name: "VAT net worth", email: `vat-net-worth-${userId}@example.com` });
  });
  after(async () => {
    await db.delete(users).where(eq(users.id, userId));
  });

  async function books({
    vat = true, opening = 0, type = "business" as "business" | "personal", bankOpened = "2026-06-01" as string | null,
  } = {}) {
    const { id } = await workspacesService.create(userId, { name: `Books ${crypto.randomUUID()}`, type, currency: "GBP" });
    if (vat) await updateVatSettings(userId, id, { startDate: START, openingBalance: opening });
    const account = (name: string, openingDate: string, openingBalance = 0, card = false) => accountsService.create(id, {
      name, accountClass: card ? "liability" : "asset", accountType: card ? "credit_card" : "checking",
      currency: "GBP", openingBalance, openingDate,
    });
    const bank = bankOpened ? await account("Bank", bankOpened, 1000) : null;
    const add = (payment: Partial<ledger.CreateInput> & Pick<ledger.CreateInput, "type" | "amount">) =>
      ledger.create(id, { accountId: bank?.id, category: "Work", date: "2026-08-10", ...payment });
    const sale = (more = {}) => add({ type: "income", amount: 1200, vatAmount: 200, ...more });
    const purchase = (more = {}) => add({ type: "expense", amount: 600, vatAmount: 100, ...more });
    const hmrc = (amount: number, more = {}) => add({ type: "expense", amount, vatSettlement: true, ...more });
    /** Net worth, the VAT in it (above zero is owed), and how many payments the VAT leaves out. */
    const read = async () => {
      const { netWorth, vat: row } = await getNetWorthSummary(id);
      return [netWorth, row?.owed, row?.leftOutCount];
    };
    return { id, bank, account, add, sale, purchase, hmrc, read };
  }

  it("takes off the opening amount and the VAT in payments, until HMRC is paid", async () => {
    const b = await books({ opening: 300 });
    assert.deepEqual(await b.read(), [700, 300, 0]);
    await b.sale();
    assert.deepEqual(await b.read(), [1700, 500, 0], "a £1,200 sale adds the £1,000 that is yours");
    await b.purchase();
    assert.deepEqual(await b.read(), [1200, 400, 0], "a £600 purchase costs £500");
    const { assets, liabilities, accountAssets, debtsOwed } = await getNetWorthSummary(b.id);
    assert.deepEqual([assets, liabilities, accountAssets, debtsOwed], [1600, 400, 1600, 0]);
    await b.hmrc(400);
    assert.deepEqual(await b.read(), [1200, 0, 0], "paying HMRC changes nothing");
  });

  it("adds a refund due as something you have, until it arrives", async () => {
    const b = await books({ opening: -50 });
    await b.purchase();
    assert.deepEqual(await b.read(), [550, -150, 0]);
    const { assets, liabilities } = await getNetWorthSummary(b.id);
    assert.deepEqual([assets, liabilities], [550, 0]);
    await b.hmrc(150, { type: "income" });
    assert.deepEqual(await b.read(), [550, 0, 0]);
  });

  it("counts a pending payment only when the account balance does", async () => {
    const b = await books({ opening: 300 });
    for (const pending of [
      await b.sale({ status: "pending" }), await b.purchase({ status: "pending" }), await b.hmrc(300, { status: "pending" }),
    ]) {
      const [netWorth, owed] = await b.read();
      const vat = Number(pending.type === "income" ? pending.vatAmount : -Number(pending.vatAmount));
      const cash = Number(pending.type === "income" ? pending.amount : -Number(pending.amount));
      await ledger.update(b.id, pending.id, { status: "cleared" });
      assert.deepEqual((await b.read()).slice(0, 2), [Number(netWorth) + cash - vat, Number(owed) + vat]);
    }
    assert.deepEqual(await b.read(), [1200, 100, 0]);
    await b.sale({ status: "pending" });
    assert.deepEqual(await b.read(), [1200, 100, 1]);
    assert.equal((await getVatPosition(b.id))?.owed, 300, "the VAT page does count it");
  });

  it("leaves out payments that no balance shows, so paying HMRC cannot raise net worth", async () => {
    const b = await books({ opening: 300 });
    const payments = [
      await b.hmrc(300, { accountId: null }), await b.sale({ accountId: null }), await b.purchase({ accountId: null }),
    ];
    assert.deepEqual(await b.read(), [700, 300, 3]);
    for (const { id } of payments) await ledger.update(b.id, id, { accountId: b.bank!.id });
    assert.deepEqual(await b.read(), [1200, 100, 0], "the same as entering them in the account");
  });

  it("counts payments the opening balances already include", async () => {
    const b = await books({ opening: 300, bankOpened: "2026-09-01" });
    await b.sale();
    await b.hmrc(300, { accountId: null });
    assert.deepEqual(await b.read(), [800, 200, 0]);
    await b.sale({ accountId: null, date: "2026-09-01" });
    assert.deepEqual(await b.read(), [800, 200, 1], "from the opening date on, the balance would show it");

    const older = await b.account("Old bank", "2026-08-01");
    assert.deepEqual(await b.read(), [500, 500, 2], "the older account's balance would show the HMRC payment");
    await accountsService.update(b.id, older.id, { isActive: false });
    assert.deepEqual(await b.read(), [500, 500, 2], "archiving an empty account changes nothing");
  });

  it("counts every cleared payment when there are no accounts", async () => {
    const b = await books({ opening: 300, bankOpened: null });
    await b.sale();
    await b.hmrc(300);
    assert.deepEqual(await b.read(), [-200, 200, 0]);
  });

  it("keeps VAT owed when the account it went through is archived", async () => {
    const b = await books();
    await b.sale();
    const savings = await b.account("Savings", "2026-06-01");
    await accountsService.createTransfer(b.id, {
      fromAccountId: b.bank!.id, toAccountId: savings.id, amount: 2200, date: "2026-08-11",
    });
    assert.deepEqual(await b.read(), [2000, 200, 0]);
    await accountsService.update(b.id, b.bank!.id, { isActive: false });
    assert.deepEqual(await b.read(), [2000, 200, 0]);
  });

  it("reclaims the VAT on a card purchase beside the card balance", async () => {
    const b = await books();
    const card = await b.account("Card", "2026-06-01", 0, true);
    await b.purchase({ accountId: card.id });
    const { liabilities, accountLiabilities, netWorth } = await getNetWorthSummary(b.id);
    assert.deepEqual([liabilities, accountLiabilities, netWorth], [600, 600, 500]);
  });

  it("does not count VAT from before the start date, which the opening amount covers", async () => {
    const b = await books({ opening: 200 });
    await b.sale({ date: "2026-06-30" });
    assert.deepEqual(await b.read(), [2000, 200, 0]);
  });

  it("does not raise net worth when an old bank is emptied into a new one and archived", async () => {
    const b = await books({ opening: 300 });
    await b.hmrc(300, { accountId: null });
    assert.deepEqual(await b.read(), [700, 300, 1]);
    const next = await b.account("New bank", "2026-09-01");
    await accountsService.createTransfer(b.id, {
      fromAccountId: b.bank!.id, toAccountId: next.id, amount: 1000, date: "2026-09-02",
    });
    await accountsService.update(b.id, b.bank!.id, { isActive: false });
    assert.deepEqual(await b.read(), [700, 300, 1]);
  });

  it("waits for the VAT start date", async () => {
    const b = await books({ opening: 300 });
    const today = formatUtcDate(new Date());
    await updateVatSettings(userId, b.id, { startDate: addUtcDays(today, 2) });
    assert.deepEqual(await b.read(), [1000, undefined, undefined]);
    await updateVatSettings(userId, b.id, { startDate: today });
    assert.deepEqual(await b.read(), [700, 300, 0]);
  });

  it("shows no row and the same figure with VAT off or in a personal workspace", async () => {
    for (const type of ["business", "personal"] as const) {
      const b = await books({ vat: false, type });
      await b.add({ type: "income", amount: 1200 });
      await b.add({ type: "expense", amount: 600 });
      const summary = await getNetWorthSummary(b.id);
      assert.equal(summary.vat, null);
      assert.deepEqual([summary.assets, summary.liabilities, summary.netWorth], [1600, 0, 1600]);
    }
  });
});
