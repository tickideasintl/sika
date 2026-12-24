import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { accountTransfers, debtPayments, transactionDocuments, transactions, users } from "@/db/schema";
import { openQuestions, type ImportAnswers, type MatchKind } from "@/lib/import-matching";
import { analyzeQifImport } from "@/lib/structured-transaction-import";
import { analyzeTransactionImport, type TransactionImportAnalysis } from "@/lib/transaction-import";
import { getAnalytics } from "./analytics";
import * as clientsService from "./clients";
import * as debtsService from "./debts-credits";
import * as accountsService from "./financial-accounts";
import { getNetWorthSummary } from "./net-worth";
import * as projectsService from "./projects";
import * as outgoingsService from "./recurring-outgoings";
import { applyChristianStewardshipPreset, getReserveSummary } from "./stewardship-allocations";
import * as txService from "./transactions";
import { changeToTransfer, getTransferOptions } from "./transfer-matching";
import { getVatPosition, updateVatSettings } from "./vat";
import * as workspacesService from "./workspaces";
import { settle } from "@/lib/recurring-money-occurrences";

const WISE_HEADER = '"TransferWise ID",Date,"Date Time",Amount,Currency,Description,"Payment Reference","Running Balance","Exchange From","Exchange To","Exchange Rate","Payer Name","Payee Name","Payee Account Number",Merchant,"Card Last Four Digits","Card Holder Full Name",Attachment,Note,"Total fees","Exchange To Amount"';
const WISE = `${WISE_HEADER}
TRANSFER-2,10-06-2026,"10-06-2026 09:30:00.000",-396.46,GBP,Sent money to Shenzhen Supplier,INV-7,3.54,GBP,USD,1.26800,,Shenzhen Supplier,,,,,,,2.14,500.00
TRANSFER-1,09-06-2026,"09-06-2026 14:02:11.000",400.00,GBP,Received money from A Example,,400.00,,,,A Example,,,,,,,,0.00,`;
const REVOLUT = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
TOPUP,Current,2026-06-09 14:02:11,2026-06-09 14:02:12,Payment from A Example,400.00,0.00,GBP,COMPLETED,400.00
CARD_PAYMENT,Current,2026-06-10 08:00:00,,Declined shop,-20.00,0.00,GBP,REVERTED,
TRANSFER,Current,2026-06-10 09:30:00,2026-06-10 09:31:00,To Shenzhen Supplier,-394.32,2.14,GBP,COMPLETED,3.54`;
const BANK = "Date,Amount,Notes\n09/06/2026,-400.00,TOP UP";

describe("importing transfers", { skip: process.env.DATABASE_URL ? false : "requires DATABASE_URL" }, () => {
  const made: string[] = [];
  let userId: string;

  before(async () => {
    userId = crypto.randomUUID();
    await db.insert(users).values({ id: userId, name: "Transfers", email: `transfers-${userId}@example.com` });
    made.push(userId);
  });
  after(async () => {
    await db.delete(users).where(inArray(users.id, made));
  });

  async function books() {
    const { id } = await workspacesService.create(userId, {
      name: `Books ${crypto.randomUUID().slice(0, 8)}`, type: "business", currency: "GBP",
    });
    const account = (name: string, openingBalance: number, card = false) => accountsService.create(id, {
      name, accountClass: card ? "liability" : "asset", accountType: card ? "credit_card" : "checking",
      currency: "GBP", openingBalance, openingDate: "2026-05-01",
    });
    const bank = await account("Bank", 1000);
    const wise = await account("Wise", 0);
    const balance = async (accountId: string) =>
      Number((await accountsService.getById(id, accountId)).currentBalance.toFixed(2));
    const read = async () => {
      const month = await getAnalytics(id, "custom", { startDate: "2026-06-01", endDate: "2026-06-30" });
      return {
        income: month.totalIncome,
        expenses: month.totalExpenses,
        bank: await balance(bank.id),
        wise: await balance(wise.id),
        netWorth: (await getNetWorthSummary(id)).netWorth,
      };
    };
    return { id, bank, wise, account, read };
  }

  const toRows = (analysis: TransactionImportAnalysis) => {
    assert.ok(analysis.validRowCount > 0);
    return analysis.validRows.map((row) => ({ ...row, swappedDate: analysis.dates.swapped[row.lineNumber] }));
  };
  const csv = (text: string) => toRows(analyzeTransactionImport(text, undefined, "GBP"));
  const review = (workspaceId: string, accountId: string | null, rows: txService.ImportInput[]) =>
    txService.reviewImport(workspaceId, accountId, rows);

  /** Answer yes to every question of these kinds and no to the rest, as the review screen would. */
  async function importAnswering(
    workspaceId: string, accountId: string | null, rows: txService.ImportInput[], yes: MatchKind[] = [], extra: ImportAnswers = {},
  ) {
    const { questions = [] } = await review(workspaceId, accountId, rows);
    const answers: ImportAnswers = structuredClone(extra);
    const asked: MatchKind[] = [];
    for (let open = openQuestions(questions, answers); open.size > 0; open = openQuestions(questions, answers)) {
      const [lineNumber, option] = [...open][0];
      asked.push(option.kind);
      const answer = answers[lineNumber] ?? {};
      answers[lineNumber] = yes.includes(option.kind)
        ? { match: option.id }
        : { ...answer, declined: [...(answer.declined ?? []), option.id] };
    }
    return { asked, result: await txService.importRows(workspaceId, accountId, rows, "GBP", answers) };
  }

  const RIGHT = { income: 0, expenses: 396.46, bank: 600, wise: 3.54, netWorth: 603.54 };
  const transfersOf = (workspaceId: string) =>
    db.select().from(accountTransfers).where(eq(accountTransfers.workspaceId, workspaceId));

  for (const [name, text] of [["Wise", WISE], ["Revolut", REVOLUT]]) {
    it(`counts a ${name} top-up once, bank file first, and skips both files the second time`, async () => {
      const b = await books();
      const first = await importAnswering(b.id, b.bank.id, csv(BANK));
      assert.deepEqual(first.asked, []);
      assert.equal((await b.read()).expenses, 400, "nobody has said yet that it is a transfer");
      const second = await importAnswering(b.id, b.wise.id, csv(text), ["side"]);
      assert.deepEqual(second.asked, ["side"]);
      assert.deepEqual(await b.read(), RIGHT);
      for (const [account, file] of [[b.bank, BANK], [b.wise, text]] as const) {
        const again = await importAnswering(b.id, account.id, csv(file));
        assert.deepEqual(again.asked, []);
        assert.equal(again.result.importedIds.length, 0);
        assert.equal(again.result.duplicateLineNumbers.length, csv(file).length);
      }
      assert.deepEqual(await b.read(), RIGHT);
    });

    it(`counts a ${name} top-up once, ${name} file first`, async () => {
      const b = await books();
      await importAnswering(b.id, b.wise.id, csv(text));
      const second = await importAnswering(b.id, b.bank.id, csv(BANK), ["side"]);
      assert.deepEqual(second.asked, ["side"]);
      assert.deepEqual(await b.read(), RIGHT);
      assert.equal((await transfersOf(b.id))[0].date, "2026-06-09");
      assert.equal((await importAnswering(b.id, b.wise.id, csv(text))).result.importedIds.length, 0);
      assert.deepEqual(await b.read(), RIGHT);
    });
  }

  it("records a row marked as a transfer, then matches the other file to it in either order", async () => {
    for (const bankFirst of [true, false]) {
      const b = await books();
      const topUp = csv(WISE).find((row) => row.type === "income")!;
      const files = [
        { account: b.bank, other: b.wise, rows: csv(BANK), line: 2 },
        { account: b.wise, other: b.bank, rows: csv(WISE), line: topUp.lineNumber },
      ];
      if (!bankFirst) files.reverse();
      const [one, two] = files;
      const marked = await importAnswering(b.id, one.account.id, one.rows, [], {
        [one.line]: { transferAccountId: one.other.id },
      });
      assert.deepEqual(marked.result.transferLineNumbers, [one.line]);
      const matched = await importAnswering(b.id, two.account.id, two.rows, ["transfer"]);
      assert.deepEqual(matched.asked, ["transfer"]);
      assert.deepEqual(await b.read(), RIGHT);
      assert.equal((await transfersOf(b.id)).length, 1);
      for (const { account, rows } of files) {
        const again = await importAnswering(b.id, account.id, rows);
        assert.deepEqual([again.asked, again.result.importedIds], [[], []]);
      }
    }
  });

  it("matches a transfer entered by hand", async () => {
    const b = await books();
    await accountsService.createTransfer(b.id, {
      fromAccountId: b.bank.id, toAccountId: b.wise.id, amount: 400, date: "2026-06-08",
    });
    assert.deepEqual((await importAnswering(b.id, b.bank.id, csv(BANK), ["transfer"])).asked, ["transfer"]);
    assert.deepEqual((await importAnswering(b.id, b.wise.id, csv(WISE), ["transfer"])).asked, ["transfer"]);
    assert.deepEqual(await b.read(), RIGHT);
  });

  it("refuses to import until every possible match is answered, and changes nothing", async () => {
    const b = await books();
    await txService.importRows(b.id, b.bank.id, csv(BANK), "GBP");
    const before = await b.read();
    await assert.rejects(txService.importRows(b.id, b.wise.id, csv(WISE), "GBP"), /1 row may already be in Sika/);
    await assert.rejects(
      txService.importRows(b.id, b.wise.id, csv(WISE), "GBP", { 3: { match: "side:somewhere-else" } }),
      /has changed since you checked/,
    );
    assert.deepEqual(await b.read(), before);
  });

  it("asks before treating an import as a payment already typed in", async () => {
    const typed = { amount: 394.21, date: "2026-06-08", type: "expense" as const, category: "Supplies", payee: "Shenzhen Supplier" };
    const rows = csv("Date,Amount,Notes\n2026-06-10,-394.21,CARD 1234 SHENZHEN");

    const same = await books();
    const entry = await txService.create(same.id, { ...typed, accountId: same.bank.id, status: "pending" });
    assert.deepEqual((await importAnswering(same.id, same.bank.id, rows, ["payment"])).asked, ["payment"]);
    assert.equal((await same.read()).expenses, 394.21);
    const kept = await txService.getById(same.id, entry.id);
    assert.deepEqual([kept?.category, kept?.date, kept?.status], ["Supplies", "2026-06-08", "cleared"]);
    assert.deepEqual((await importAnswering(same.id, same.bank.id, rows)).result.duplicateLineNumbers, [2]);

    const different = await books();
    await txService.create(different.id, { ...typed, accountId: different.bank.id });
    const added = await importAnswering(different.id, different.bank.id, rows);
    assert.equal(added.result.importedIds.length, 1);
    assert.equal((await different.read()).expenses, 788.42);

    const unrelated = await books();
    await txService.create(unrelated.id, { ...typed, accountId: unrelated.wise.id });
    await txService.create(unrelated.id, { ...typed, accountId: unrelated.bank.id, date: "2026-06-04" });
    await txService.create(unrelated.id, { ...typed, accountId: unrelated.bank.id, type: "income" });
    assert.equal((await review(unrelated.id, unrelated.bank.id, rows)).questions, undefined);
  });

  it("asks about a gift typed in, which a bank file can only call an expense", async () => {
    const b = await books();
    await txService.create(b.id, { amount: 50, date: "2026-06-07", type: "giving", category: "Tithe", accountId: b.bank.id });
    const { asked } = await importAnswering(b.id, b.bank.id, csv("Date,Amount\n2026-06-08,-50.00"), ["payment"]);
    assert.deepEqual(asked, ["payment"]);
    assert.equal((await b.read()).expenses, 0);
  });

  it("recognises rows imported when QIF dates were read month first, and corrects them", async () => {
    const qif = "!Type:Bank\nD07/06/2026\nT-25.00\nMStationery\n^\nD08/06/2026\nT-30.00\nMPostage\n^";
    const b = await books();
    const read = (order: "day" | "month") => toRows(analyzeQifImport(qif, "GBP", order));
    await importAnswering(b.id, b.bank.id, read("month").map((row) => ({ ...row, swappedDate: undefined })));
    const { asked, result } = await importAnswering(b.id, b.bank.id, read("day"), ["misdated"]);
    assert.deepEqual(asked, ["misdated", "misdated"]);
    assert.equal(result.importedIds.length, 0);
    const rows = await txService.list(b.id);
    assert.deepEqual(rows.map((row) => row.date).sort(), ["2026-06-07", "2026-06-08"]);
    assert.deepEqual((await importAnswering(b.id, b.bank.id, read("day"))).asked, []);
    assert.equal((await txService.list(b.id)).length, 2);
  });

  it("never adds a row twice when its bank reference is already recorded under a swapped date", async () => {
    const qif = "!Type:Bank\nD07/06/2026\nT-25.00\nN1001\n^";
    const b = await books();
    await importAnswering(b.id, b.bank.id, toRows(analyzeQifImport(qif, "GBP", "month")));
    const { asked, result } = await importAnswering(b.id, b.bank.id, toRows(analyzeQifImport(qif, "GBP", "day")));
    assert.deepEqual([asked, result.importedIds, result.duplicateLineNumbers], [["misdated"], [], [1]]);
  });

  describe("changing a transaction to a transfer", () => {
    const say = (options: { id: string }[]) => ({ match: options[0]?.id });

    it("repairs a top-up that was imported as spending and income", async () => {
      const b = await books();
      await importAnswering(b.id, b.bank.id, csv(BANK));
      await importAnswering(b.id, b.wise.id, csv(WISE));
      assert.deepEqual(await b.read(), { ...RIGHT, income: 400, expenses: 796.46 });
      const expense = (await txService.list(b.id, { accountId: b.bank.id }))[0];
      await assert.rejects(changeToTransfer(b.id, expense.id, { otherAccountId: b.wise.id }), /already has the same amount/);
      const { blocked, options } = await getTransferOptions(b.id, expense.id);
      assert.equal(blocked, null);
      await changeToTransfer(b.id, expense.id, { otherAccountId: b.wise.id, ...say(options) });
      assert.deepEqual(await b.read(), RIGHT);
      for (const [account, file] of [[b.bank, BANK], [b.wise, WISE]] as const) {
        assert.equal((await importAnswering(b.id, account.id, csv(file))).result.importedIds.length, 0);
      }
    });

    it("removes a transaction that repeats a transfer already recorded", async () => {
      const b = await books();
      await importAnswering(b.id, b.bank.id, csv(BANK));
      await accountsService.createTransfer(b.id, {
        fromAccountId: b.bank.id, toAccountId: b.wise.id, amount: 400, date: "2026-06-09",
      });
      const [expense] = await txService.list(b.id);
      const { options } = await getTransferOptions(b.id, expense.id);
      await changeToTransfer(b.id, expense.id, { otherAccountId: b.wise.id, ...say(options) });
      assert.deepEqual(await b.read(), { income: 0, expenses: 0, bank: 600, wise: 400, netWorth: 1000 });
      assert.equal((await importAnswering(b.id, b.bank.id, csv(BANK))).result.importedIds.length, 0);
    });

    it("keeps a reconciled balance exactly as it was, and refuses when it could not", async () => {
      const b = await books();
      await importAnswering(b.id, b.bank.id, csv(BANK));
      const agreed = await accountsService.reconcile(b.id, b.bank.id, { statementDate: "2026-06-30", statementBalance: 600 });
      assert.equal(agreed.reconciled, true);
      const [expense] = await txService.list(b.id);
      assert.equal(expense.status, "reconciled");
      await accountsService.reconcile(b.id, b.wise.id, { statementDate: "2026-06-30", statementBalance: 0 });
      await assert.rejects(
        changeToTransfer(b.id, expense.id, { otherAccountId: b.wise.id }),
        /Wise is reconciled through 30\/06\/2026, so its balance on 09\/06\/2026 cannot change/,
      );
      assert.equal((await b.read()).expenses, 400);
      const savings = await b.account("Savings", 0);
      await changeToTransfer(b.id, expense.id, { otherAccountId: savings.id });
      const bank = await accountsService.assertInWorkspace(b.id, b.bank.id);
      assert.equal(await accountsService.balanceAt(bank, "2026-06-30"), 600);
      assert.equal(await accountsService.balanceAt(bank, "2026-06-08"), 1000);
      assert.equal((await b.read()).expenses, 0);
    });

    it("matches the other file to a reconciled payment without moving its balance", async () => {
      const b = await books();
      await importAnswering(b.id, b.bank.id, csv(BANK));
      await accountsService.reconcile(b.id, b.bank.id, { statementDate: "2026-06-30", statementBalance: 600 });
      await importAnswering(b.id, b.wise.id, csv(WISE.replace("09-06-2026,", "11-06-2026,")), ["side"]);
      assert.deepEqual(await b.read(), RIGHT);
      assert.equal((await transfersOf(b.id))[0].date, "2026-06-09");
    });

    it("refuses transactions something else relies on, and says why", async () => {
      const b = await books();
      const spend = { amount: 400, date: "2026-06-09", type: "expense" as const, category: "Other", accountId: b.bank.id };
      const refused = async (id: string, reason: RegExp) => {
        assert.match((await getTransferOptions(b.id, id)).blocked ?? "", reason);
        await assert.rejects(changeToTransfer(b.id, id, { otherAccountId: b.wise.id }), reason);
        assert.ok(await txService.getById(b.id, id), "it is still there");
      };
      const client = await clientsService.create(b.id, { name: "Hotel Ltd" });
      await refused((await txService.create(b.id, { ...spend, clientId: client.id })).id, /recorded against Hotel Ltd/);
      await refused((await txService.create(b.id, { ...spend, status: "pending" })).id, /still pending/);
      await refused(
        (await txService.create(b.id, { ...spend, originalCurrency: "USD", originalAmount: 500 })).id, /payment in USD/,
      );
      const today = new Date().toISOString().slice(0, 10);
      const outgoing = await outgoingsService.create(b.id, {
        name: "Rent", amount: 400, category: "Rent", dayOfMonth: 1, frequency: "monthly",
      });
      const paid = await settle(b.id, {
        action: "mark-paid", occurrenceId: `recurring-money:${outgoing.id}:${today.slice(0, 7)}-01`, paidAt: today,
      });
      await refused(paid.transactionId, /payment for Rent\. Undo that payment first/);
    });

    it("does not let the only record of spending on a debt disappear", async () => {
      const b = await books();
      const card = await b.account("Card", 300, true);
      await debtsService.create(b.id, {
        name: "Barclaycard", debtType: "credit_card", currentBalance: 300, financialAccountId: card.id, paymentsInTransactions: true,
      });
      const payment = await txService.create(b.id, {
        amount: 100, date: "2026-06-12", type: "expense", category: "Card", accountId: b.bank.id,
      });
      await assert.rejects(
        changeToTransfer(b.id, payment.id, { otherAccountId: card.id }),
        /only record of this spending on Barclaycard.*Record the purchases on Card first/,
      );
      await txService.create(b.id, { amount: 80, date: "2026-06-02", type: "expense", category: "Food", accountId: card.id });
      await changeToTransfer(b.id, payment.id, { otherAccountId: card.id });
      assert.equal((await b.read()).expenses, 80);
      assert.equal((await accountsService.getById(b.id, card.id)).currentBalance, 280);
    });

    it("gives back what false income set aside for giving", async () => {
      const b = await books();
      await applyChristianStewardshipPreset(b.id, "2026-06-01");
      const reserved = async () => (await getReserveSummary(b.id)).reduce((sum, item) => sum + item.remainingReserveMinor, 0);
      await importAnswering(b.id, b.wise.id, csv(WISE));
      assert.ok(await reserved() > 0);
      await importAnswering(b.id, b.bank.id, csv(BANK), ["side"]);
      assert.equal(await reserved(), 0);
    });

    it("asks for the account of a transaction that has none, and stays in its workspace", async () => {
      const [b, other] = [await books(), await books()];
      const loose = await txService.create(b.id, { amount: 400, date: "2026-06-09", type: "expense", category: "Other" });
      await assert.rejects(changeToTransfer(b.id, loose.id, { otherAccountId: b.wise.id }), /Choose the account/);
      await assert.rejects(changeToTransfer(other.id, loose.id, { otherAccountId: other.wise.id }), /not found/);
      await assert.rejects(
        changeToTransfer(b.id, loose.id, { otherAccountId: other.wise.id, accountId: b.bank.id }), /not found/,
      );
      await changeToTransfer(b.id, loose.id, { otherAccountId: b.wise.id, accountId: b.bank.id });
      assert.deepEqual(await b.read(), { income: 0, expenses: 0, bank: 600, wise: 400, netWorth: 1000 });
    });
  });

  describe("fees, opening dates and debts", () => {
    const fees = { addedFee: "Fee" };
    const withFee = (text: string, mapping: Record<string, string> = fees) => toRows(analyzeTransactionImport(text, mapping, "GBP"));

    it("moves only what arrives and keeps the fee as spending, in either order", async () => {
      const right = { income: 0, expenses: 2, bank: 898, wise: 100, netWorth: 998 };
      const sent = withFee("Date,Amount,Fee,Notes\n2026-06-09,-100.00,2.00,To Wise");
      const included = withFee("Date,Amount,Fee,Notes\n2026-06-09,-102.00,2.00,To Wise", { includedFee: "Fee" });
      const arrived = csv("Date,Amount,Notes\n2026-06-09,100.00,From bank");

      const marked = await books();
      const mark = { 2: { transferAccountId: marked.wise.id } };
      await importAnswering(marked.id, marked.bank.id, sent, [], mark);
      assert.deepEqual(await marked.read(), right);
      assert.deepEqual((await importAnswering(marked.id, marked.wise.id, arrived, ["transfer"])).asked, ["transfer"]);
      assert.deepEqual((await importAnswering(marked.id, marked.bank.id, sent)).result.duplicateLineNumbers, [2]);
      assert.deepEqual(await marked.read(), right);

      for (const rows of [sent, included]) {
        const second = await books();
        await importAnswering(second.id, second.wise.id, arrived);
        assert.deepEqual((await importAnswering(second.id, second.bank.id, rows, ["side"])).asked, ["side"]);
        assert.deepEqual(await second.read(), right);
        const first = await books();
        await accountsService.createTransfer(first.id, {
          fromAccountId: first.bank.id, toAccountId: first.wise.id, amount: 100, date: "2026-06-09",
        });
        await importAnswering(first.id, first.bank.id, rows, ["transfer"]);
        assert.deepEqual(await first.read(), right);
      }
    });

    it("removes the fee with its transfer, so the row can be imported again", async () => {
      const b = await books();
      const rows = withFee("Date,Amount,Fee,Notes\n2026-06-09,-100.00,2.00,To Wise");
      const mark = { 2: { transferAccountId: b.wise.id } };
      await importAnswering(b.id, b.bank.id, rows, [], mark);
      await accountsService.removeTransfer(b.id, (await transfersOf(b.id))[0].id);
      assert.deepEqual(await b.read(), { income: 0, expenses: 0, bank: 1000, wise: 0, netWorth: 1000 });
      await importAnswering(b.id, b.bank.id, rows, [], mark);
      assert.deepEqual(await b.read(), { income: 0, expenses: 2, bank: 898, wise: 100, netWorth: 998 });
    });

    it("deletes an edited fee by the same rules as any transaction", async () => {
      const b = await books();
      await applyChristianStewardshipPreset(b.id, "2026-06-01");
      const third = await b.account("Third", 10);
      const rows = withFee("Date,Amount,Fee,Notes\n2026-06-09,-100.00,2.00,To Wise");
      const mark = { 2: { transferAccountId: b.wise.id } };
      await importAnswering(b.id, b.bank.id, rows, [], mark);
      const [fee] = await txService.list(b.id);
      const reserved = async () => (await getReserveSummary(b.id)).reduce((sum, item) => sum + item.remainingReserveMinor, 0);
      await txService.update(b.id, fee.id, { type: "income", category: "Other" });
      assert.ok(await reserved() > 0);
      await accountsService.removeTransfer(b.id, (await transfersOf(b.id))[0].id);
      assert.deepEqual([await reserved(), (await txService.list(b.id)).length], [0, 0]);

      await importAnswering(b.id, b.bank.id, rows, [], mark);
      const [again] = await txService.list(b.id);
      await txService.update(b.id, again.id, { accountId: third.id });
      await accountsService.reconcile(b.id, third.id, { statementDate: "2026-06-30", statementBalance: 8 });
      await assert.rejects(accountsService.removeTransfer(b.id, (await transfersOf(b.id))[0].id), /fee .* is reconciled/);
      assert.equal((await accountsService.getById(b.id, third.id)).currentBalance, 8);
      assert.equal((await transfersOf(b.id)).length, 1);
    });

    it("compares a payment logged on a debt with what reached it, without the fee", async () => {
      const b = await books();
      const card = await b.account("Card", 300, true);
      const debt = await debtsService.create(b.id, {
        name: "Barclaycard", debtType: "credit_card", currentBalance: 300, financialAccountId: card.id, paymentsInTransactions: false,
      });
      await db.insert(debtPayments).values({
        id: crypto.randomUUID(), userId, debtId: debt.id, amount: "100.00", paidAt: "2026-06-09",
      });
      const rows = withFee("Date,Amount,Fee,Notes\n2026-06-09,-100.00,2.00,Card");
      await importAnswering(b.id, b.bank.id, rows, [], { 2: { transferAccountId: card.id } });
      assert.equal((await transfersOf(b.id))[0].amount, "100.00");
    });

    it("does not match a transfer the account's balance leaves out", async () => {
      const b = await books();
      const late = await accountsService.create(b.id, {
        name: "Late", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-06-10",
      });
      await accountsService.createTransfer(b.id, {
        fromAccountId: b.bank.id, toAccountId: late.id, amount: 100, date: "2026-06-09",
      });
      const rows = withFee("Date,Amount,Fee\n2026-06-10,100.00,2.00");
      await assert.rejects(importAnswering(b.id, late.id, rows, ["transfer"]), /Late opened on 10\/06\/2026/);
      assert.equal((await txService.list(b.id)).length, 0);
    });

    it("takes a fee off money received once, for the balance and for the rate", async () => {
      const b = await books();
      const text = "Date,Amount,Fee,Sent in,Sent\n2026-06-09,80.00,2.00,USD,100.00\n2026-06-10,5.00,3.00,USD,6.25";
      const rows = withFee(text, { addedFee: "Fee", originalCurrency: "Sent in", originalAmount: "Sent" });
      assert.deepEqual(rows.map(({ amount, feeAmount }) => [amount, feeAmount ?? null]), [[78, null], [2, null]]);
      await importAnswering(b.id, b.bank.id, rows);
      assert.equal((await b.read()).bank, 1080);
    });

    it("dates a transfer so both balances still count it", async () => {
      const b = await books();
      const late = await accountsService.create(b.id, {
        name: "Late", accountClass: "asset", accountType: "checking", currency: "GBP", openingBalance: 0, openingDate: "2026-06-10",
      });
      await importAnswering(b.id, b.bank.id, csv(BANK));
      await importAnswering(b.id, late.id, csv("Date,Amount\n2026-06-11,400.00"), ["side"]);
      assert.equal((await accountsService.getById(b.id, late.id)).currentBalance, 400);
      assert.equal((await transfersOf(b.id))[0].date, "2026-06-11");
      assert.deepEqual([(await b.read()).bank, (await b.read()).netWorth], [600, 1000]);
    });

    it("keeps the only record of spending on a debt, whichever file comes first", async () => {
      const b = await books();
      const card = await b.account("Card", 300, true);
      await debtsService.create(b.id, {
        name: "Barclaycard", debtType: "credit_card", currentBalance: 300, financialAccountId: card.id, paymentsInTransactions: true,
      });
      const [credit, debit] = [csv("Date,Amount,Notes\n2026-06-12,100.00,Paid"), csv("Date,Amount,Notes\n2026-06-12,-100.00,Card")];
      await importAnswering(b.id, card.id, credit);
      await assert.rejects(importAnswering(b.id, b.bank.id, debit, ["side"]), /only record of this spending on Barclaycard/);
      await assert.rejects(
        importAnswering(b.id, b.bank.id, debit, [], { 2: { transferAccountId: card.id } }), /only record of this spending on Barclaycard/,
      );
      await importAnswering(b.id, b.bank.id, debit);
      assert.equal((await b.read()).expenses, 100);
    });

    it("matches a transaction that had no account past its chosen account's reconciled date", async () => {
      const b = await books();
      const loose = await txService.create(b.id, { amount: 400, date: "2026-06-09", type: "expense", category: "Other" });
      const { id } = await txService.create(b.id, { amount: 400, date: "2026-06-11", type: "income", category: "Other", accountId: b.wise.id });
      await accountsService.reconcile(b.id, b.bank.id, { statementDate: "2026-06-10", statementBalance: 1000 });
      await accountsService.reconcile(b.id, b.wise.id, { statementDate: "2026-06-11", statementBalance: 400 });
      const { options } = await getTransferOptions(b.id, loose.id, b.bank.id);
      assert.deepEqual([options[0].id, options[0].blocked], [`side:${id}`, null]);
      await changeToTransfer(b.id, loose.id, { otherAccountId: b.wise.id, accountId: b.bank.id, match: options[0].id });
      assert.equal((await transfersOf(b.id))[0].date, "2026-06-11");
      const bank = await accountsService.assertInWorkspace(b.id, b.bank.id);
      assert.equal(await accountsService.balanceAt(bank, "2026-06-10"), 1000);
    });

    it("keeps a transaction when a document arrives while it is being changed", async () => {
      const b = await books();
      const gift = await txService.create(b.id, { amount: 50, date: "2026-06-09", type: "giving", category: "Tithe", accountId: b.bank.id });
      let changing: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        await tx.select().from(transactions).where(eq(transactions.id, gift.id)).for("update");
        changing = changeToTransfer(b.id, gift.id, { otherAccountId: b.wise.id });
        changing.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 300));
        await tx.insert(transactionDocuments).values({
          id: crypto.randomUUID(), userId, workspaceId: b.id, transactionId: gift.id, storageKey: `${b.id}/gift.pdf`, fileName: "gift.pdf",
        });
      });
      await assert.rejects(changing!, /receipt or document attached/);
      assert.ok(await txService.getById(b.id, gift.id));
    });

    it("asks about rows imported before their bank reference was matched", async () => {
      const b = await books();
      const text = "Date,Amount,Description,TransferWise ID,Running Balance\n2026-06-10,-25.00,Paper,CARD-9,10.00";
      const before = toRows(analyzeTransactionImport(text, { externalId: null }, "GBP"));
      await importAnswering(b.id, b.wise.id, before);
      const { asked, result } = await importAnswering(b.id, b.wise.id, csv(text), ["payment"]);
      assert.deepEqual([asked, result.importedIds], [["payment"], []]);
      assert.deepEqual((await importAnswering(b.id, b.wise.id, csv(text))).result.duplicateLineNumbers, [2]);
      assert.equal((await b.read()).expenses, 25);
    });
  });

  describe("with VAT turned on", () => {
    const withVat = async () => {
      const b = await books();
      await updateVatSettings(userId, b.id, { startDate: "2026-06-01", openingBalance: 0 });
      const vat = async () => {
        const { collected, reclaimed, paidToHmrc, owed, uncheckedCount } = (await getVatPosition(b.id))!;
        return { collected, reclaimed, paidToHmrc, owed, uncheckedCount };
      };
      return { ...b, vat };
    };
    const NONE = { collected: 0, reclaimed: 0, paidToHmrc: 0, owed: 0, uncheckedCount: 0 };

    it("never turns a payment with VAT or an HMRC mark into a transfer", async () => {
      const paid = { amount: 400, date: "2026-06-09", type: "expense" as const, category: "Other" };
      for (const [vat, reason, position] of [
        [{ vatAmount: 66.67 }, /has £66\.67 of VAT recorded/, { ...NONE, reclaimed: 66.67, owed: -66.67 }],
        [{ vatSettlement: true }, /marked as a payment to or from HMRC/, { ...NONE, paidToHmrc: 400, owed: -400 }],
      ] as const) {
        const b = await withVat();
        const { id } = await txService.create(b.id, { ...paid, ...vat, accountId: b.bank.id });
        assert.match((await getTransferOptions(b.id, id)).blocked ?? "", reason);
        await assert.rejects(changeToTransfer(b.id, id, { otherAccountId: b.wise.id }), reason);

        const rows = csv(WISE);
        const { questions = [] } = await review(b.id, b.wise.id, rows);
        assert.match(questions[0].options[0].blocked ?? "", reason);
        await assert.rejects(importAnswering(b.id, b.wise.id, rows, ["side"]), reason);
        assert.deepEqual(await b.vat(), position);
        assert.equal((await transfersOf(b.id)).length, 0);

        await txService.update(b.id, id, { vatAmount: 0, vatSettlement: false });
        await changeToTransfer(b.id, id, { otherAccountId: b.wise.id });
        assert.deepEqual(await b.vat(), NONE);
      }
    });

    it("leaves nothing to check on the VAT page once both sides are one transfer", async () => {
      const b = await withVat();
      await importAnswering(b.id, b.bank.id, csv(BANK));
      assert.equal((await b.vat()).uncheckedCount, 1);
      await importAnswering(b.id, b.wise.id, csv(WISE), ["side"]);
      assert.deepEqual(await b.vat(), { ...NONE, uncheckedCount: 1 }, "only the supplier payment");
    });

    it("keeps VAT and HMRC marks someone entered when a file row is matched to them", async () => {
      const b = await withVat();
      const typed = { date: "2026-06-08", type: "expense" as const, category: "Other", accountId: b.bank.id };
      const entered = [
        await txService.create(b.id, { ...typed, amount: 120, vatAmount: 20, status: "pending" }),
        await txService.create(b.id, { ...typed, amount: 60, vatAmount: 0 }),
        await txService.create(b.id, { ...typed, amount: 250, vatSettlement: true }),
      ];
      const before = await b.vat();
      assert.deepEqual(before, { ...NONE, reclaimed: 20, paidToHmrc: 250, owed: -270 });
      const file = csv("Date,Amount,Notes\n2026-06-10,-120.00,PAPER\n2026-06-10,-60.00,POST\n2026-06-10,-250.00,HMRC VAT");
      const { asked, result } = await importAnswering(b.id, b.bank.id, file, ["payment"]);
      assert.deepEqual([asked, result.importedIds], [["payment", "payment", "payment"], []]);
      assert.deepEqual(await b.vat(), before);
      const vatOf = async (id: string) => {
        const row = (await txService.getById(b.id, id))!;
        return [row.vatAmount, row.vatSettlement];
      };
      assert.deepEqual(
        await Promise.all(entered.map(({ id }) => vatOf(id))), [["20.00", false], ["0.00", false], ["250.00", true]],
      );
    });

    it("keeps VAT when the date of an earlier import is corrected", async () => {
      const qif = "!Type:Bank\nD07/06/2026\nT-120.00\nMStationery\n^";
      const b = await withVat();
      const read = (order: "day" | "month") => toRows(analyzeQifImport(qif, "GBP", order));
      const { result } = await importAnswering(b.id, b.bank.id, read("month"));
      await txService.update(b.id, result.importedIds[0], { vatAmount: 20 });
      await importAnswering(b.id, b.bank.id, read("day"), ["misdated"]);
      assert.deepEqual(await b.vat(), { ...NONE, reclaimed: 20, owed: -20 });
      assert.equal((await txService.getById(b.id, result.importedIds[0]))?.date, "2026-06-07");
    });
  });

  describe("with payments on a project", () => {
    const withProject = async () => {
      const b = await books();
      await updateVatSettings(userId, b.id, { startDate: "2026-06-01", openingBalance: 0 });
      const project = await projectsService.create(b.id, {
        name: "HDMI TV stick",
        product: {
          name: "HDMI TV stick", quantity: 100, unitPrice: 24, vatMode: "plus", vatRateBasisPoints: 2000,
          supplier: { unitPrice: 10, currency: "USD", rate: 0.8, vatMode: "none" },
        },
      });
      const labels = await projectsService.addCost(b.id, project, {
        group: "other", name: "Labels", plannedAmount: 100, vatMode: "plus", vatRateBasisPoints: 2000,
      });
      const supplier = (await projectsService.get(b.id, project)).costs.find(({ id }) => id !== labels)!.id;
      const figures = async () => ({
        project: await projectsService.get(b.id, project),
        summary: await projectsService.list(b.id),
        vat: await getVatPosition(b.id),
      });
      const pay = (input: Partial<txService.CreateInput>) => txService.create(b.id, {
        amount: 400, date: "2026-06-09", type: "expense", category: "Project costs", accountId: b.bank.id,
        projectId: project, projectCostId: labels, ...input,
      });
      return { ...b, project, labels, supplier, figures, pay };
    };
    const reason = /on the project HDMI TV stick\. Take it off the project first/;

    it("never turns a project's payment into a transfer, from the payment, its other side or a file", async () => {
      const b = await withProject();
      const paid = await b.pay({ vatAmount: 66.67 });
      const received = await b.pay({ amount: 90, type: "income", projectCostId: null });
      const before = { ...await b.figures(), ...await b.read(), rows: await txService.list(b.id) };
      const unchanged = async () => {
        assert.deepEqual({ ...await b.figures(), ...await b.read(), rows: await txService.list(b.id) }, before);
        assert.equal((await transfersOf(b.id)).length, 0);
      };
      for (const { id } of [paid, received]) {
        assert.match((await getTransferOptions(b.id, id)).blocked ?? "", reason);
        await assert.rejects(changeToTransfer(b.id, id, { otherAccountId: b.wise.id }), reason);
      }
      await unchanged();

      for (const rows of [csv(WISE), csv("Date,Amount,Notes\n2026-06-10,-90.00,To bank")]) {
        const { questions = [] } = await review(b.id, b.wise.id, rows);
        assert.match(questions[0].options[0].blocked ?? "", reason);
        await assert.rejects(importAnswering(b.id, b.wise.id, rows, ["side"]), reason);
        await unchanged();
      }

      const { id: arrived } = await txService.create(b.id, {
        amount: 400, date: "2026-06-09", type: "income", category: "Other", accountId: b.wise.id,
      });
      const withArrival = await b.read();
      const [option] = (await getTransferOptions(b.id, arrived)).options;
      assert.match(option.blocked ?? "", reason);
      await assert.rejects(changeToTransfer(b.id, arrived, { otherAccountId: b.bank.id, match: option.id }), reason);
      assert.deepEqual(await b.read(), withArrival);
      assert.equal((await transfersOf(b.id)).length, 0);

      await txService.update(b.id, paid.id, { projectId: null, vatAmount: 0 });
      await changeToTransfer(b.id, arrived, { otherAccountId: b.bank.id, match: option.id });
      assert.equal((await transfersOf(b.id)).length, 1);
    });

    it("says to take it off the project before undoing the bill it paid, as undoing needs that first", async () => {
      const b = await withProject();
      const month = new Date().toISOString().slice(0, 7);
      const { id } = await outgoingsService.create(b.id, { name: "Hosting", amount: 30, category: "Hosting", dayOfMonth: 1 });
      const { transactionId } = await settle(b.id, {
        action: "mark-paid", occurrenceId: `recurring-money:${id}:${month}-01`,
      });
      await txService.update(b.id, transactionId, { projectId: b.project, projectCostId: b.labels });
      assert.match((await getTransferOptions(b.id, transactionId)).blocked ?? "", reason);
      await txService.update(b.id, transactionId, { projectId: null });
      assert.match((await getTransferOptions(b.id, transactionId)).blocked ?? "", /Undo that payment first/);
    });

    it("keeps the project, cost and figures when a file row is matched to a typed payment", async () => {
      const b = await withProject();
      const typed = [
        await b.pay({ amount: 60, vatAmount: 10, date: "2026-06-08" }),
        await b.pay({
          amount: 410.25, date: "2026-06-08", status: "pending", projectCostId: b.supplier,
          originalCurrency: "USD", originalAmount: 500, feeAmount: 2.25,
        }),
        await b.pay({ amount: 1440, vatAmount: 240, date: "2026-06-08", type: "income", projectCostId: null }),
      ];
      const read = async () => {
        const project = await projectsService.get(b.id, b.project);
        const { unchecked: _rows, ...vat } = (await getVatPosition(b.id))!;
        // The bank confirms a payment that was waiting to clear. Nothing else may differ.
        const payments = project.payments.map((payment) => ({ ...payment, status: "any" }));
        return { project: { ...project, payments }, summary: projectsService.summarise(project), vat };
      };
      const before = await read();
      const placeOf = async (id: string) => {
        const row = (await txService.getById(b.id, id))!;
        return [row.projectId, row.projectCostId, row.status];
      };
      const file = csv("Date,Amount,Notes\n2026-06-10,-60.00,LABELS\n2026-06-10,-410.25,SHENZHEN\n2026-06-10,1440.00,CLIENT LTD");
      const { asked, result } = await importAnswering(b.id, b.bank.id, file, ["payment"]);
      assert.deepEqual([asked, result.importedIds], [["payment", "payment", "payment"], []]);
      assert.deepEqual(await read(), before);
      assert.deepEqual(await Promise.all(typed.map(({ id }) => placeOf(id))), [
        [b.project, b.labels, "cleared"], [b.project, b.supplier, "cleared"], [b.project, null, "cleared"],
      ]);
      assert.equal((await txService.list(b.id)).length, 3);
      assert.deepEqual((await importAnswering(b.id, b.bank.id, file)).result.duplicateLineNumbers, [2, 3, 4]);
      assert.deepEqual(await read(), before);
    });

    it("keeps the project when the date of an earlier import is corrected", async () => {
      const qif = "!Type:Bank\nD07/06/2026\nT-120.00\nMLabels\n^";
      const b = await withProject();
      const read = (order: "day" | "month") => toRows(analyzeQifImport(qif, "GBP", order));
      const { result: { importedIds: [id] } } = await importAnswering(b.id, b.bank.id, read("month"));
      await txService.update(b.id, id, { projectId: b.project, projectCostId: b.labels, vatAmount: 20 });
      const figures = async () => projectsService.summarise(await projectsService.get(b.id, b.project));
      const before = await figures();
      await importAnswering(b.id, b.bank.id, read("day"), ["misdated"]);
      const { projectId, projectCostId, date } = (await txService.getById(b.id, id))!;
      assert.deepEqual([projectId, projectCostId, date], [b.project, b.labels, "2026-06-07"]);
      assert.deepEqual(await figures(), before);
    });

    it("does not delete a transfer's fee that is on a project", async () => {
      const b = await withProject();
      const rows = toRows(analyzeTransactionImport("Date,Amount,Fee,Notes\n2026-06-09,-100.00,2.00,To Wise", { addedFee: "Fee" }, "GBP"));
      await importAnswering(b.id, b.bank.id, rows, [], { 2: { transferAccountId: b.wise.id } });
      const [fee] = await txService.list(b.id);
      await txService.update(b.id, fee.id, { projectId: b.project, projectCostId: b.labels });
      const [{ id }] = await transfersOf(b.id);
      const before = { ...await b.figures(), ...await b.read() };
      await assert.rejects(accountsService.removeTransfer(b.id, id), /fee .* is on a project/);
      assert.deepEqual({ ...await b.figures(), ...await b.read() }, before);
      assert.equal((await transfersOf(b.id)).length, 1);
      await txService.update(b.id, fee.id, { projectId: null });
      await accountsService.removeTransfer(b.id, id);
      assert.deepEqual([(await transfersOf(b.id)).length, (await txService.list(b.id)).length], [0, 0]);
    });
  });

  describe("with payments typed in without an account", () => {
    const FILE = `Date,Amount,Notes
2026-06-10,-60.00,LABELS
2026-06-10,-410.25,SHENZHEN
2026-06-10,1440.00,CLIENT LTD
2026-06-10,-35.00,STATIONERY
2026-06-10,250.00,HOTEL LTD`;

    const withTyped = async () => {
      const b = await books();
      await updateVatSettings(userId, b.id, { startDate: "2026-06-01", openingBalance: 0 });
      const project = await projectsService.create(b.id, {
        name: "HDMI TV stick",
        product: {
          name: "HDMI TV stick", quantity: 100, unitPrice: 24, vatMode: "plus", vatRateBasisPoints: 2000,
          supplier: { unitPrice: 10, currency: "USD", rate: 0.8, vatMode: "none" },
        },
      });
      const labels = await projectsService.addCost(b.id, project, {
        group: "other", name: "Labels", plannedAmount: 100, vatMode: "plus", vatRateBasisPoints: 2000,
      });
      const supplier = (await projectsService.get(b.id, project)).costs.find(({ id }) => id !== labels)!.id;
      const client = await clientsService.create(b.id, { name: "Hotel Ltd" });
      const type = (input: Partial<txService.CreateInput>) => txService.create(b.id, {
        amount: 60, date: "2026-06-08", type: "expense", category: "Project costs", ...input,
      });
      const typed = [
        await type({ vatAmount: 10, projectId: project, projectCostId: labels }),
        await type({
          amount: 410.25, status: "pending", projectId: project, projectCostId: supplier,
          originalCurrency: "USD", originalAmount: 500, feeAmount: 2.25,
        }),
        await type({ amount: 1440, vatAmount: 240, type: "income", category: "Sales", projectId: project }),
        await type({ amount: 35, category: "Office" }),
        await type({ amount: 250, type: "income", category: "Sales", clientId: client.id, vatAmount: 0 }),
      ];
      const figures = async () => {
        const summary = projectsService.summarise(await projectsService.get(b.id, project));
        const { unchecked: _unchecked, ...vat } = (await getVatPosition(b.id))!;
        const { income, expenses } = await b.read();
        return { summary, vat, income, expenses };
      };
      return { ...b, typed, figures };
    };
    const kinds = Array<MatchKind>(5).fill("unassigned");

    it("keeps the payment and puts it in the account after a yes", async () => {
      const b = await withTyped();
      const before = await b.figures();
      assert.equal((await b.read()).bank, 1000);
      await assert.rejects(txService.importRows(b.id, b.bank.id, csv(FILE), "GBP"), /5 rows may already be in Sika/);
      const { asked, result } = await importAnswering(b.id, b.bank.id, csv(FILE), ["unassigned"]);
      assert.deepEqual([asked, result.importedIds, result.linkedLineNumbers], [kinds, [], [2, 3, 4, 5, 6]]);
      assert.deepEqual(await b.figures(), before);
      assert.equal((await b.read()).bank, 2184.75);
      const rows = await txService.list(b.id);
      assert.equal(rows.length, 5);
      for (const typed of b.typed) {
        const { updatedAt: _updated, importFingerprint, ...row } = rows.find(({ id }) => id === typed.id)!;
        const { updatedAt: _typedUpdated, importFingerprint: _none, ...expected } = typed;
        assert.ok(importFingerprint);
        assert.deepEqual(row, { ...row, ...expected, accountId: b.bank.id, status: "cleared" });
      }
      const again = await importAnswering(b.id, b.bank.id, csv(FILE));
      assert.deepEqual([again.asked, again.result.importedIds, again.result.duplicateLineNumbers], [[], [], [2, 3, 4, 5, 6]]);
      assert.equal((await b.read()).bank, 2184.75);
    });

    it("imports the row and leaves the payment alone after a no", async () => {
      const b = await withTyped();
      const before = await b.figures();
      const { asked, result } = await importAnswering(b.id, b.bank.id, csv(FILE));
      assert.deepEqual([asked, result.importedIds.length], [kinds, 5]);
      const after = await b.figures();
      assert.deepEqual(after.summary, before.summary);
      assert.deepEqual(
        [after.vat.collected, after.vat.reclaimed, after.vat.owed], [before.vat.collected, before.vat.reclaimed, before.vat.owed],
      );
      assert.equal((await b.read()).bank, 2184.75);
      const rows = await txService.list(b.id);
      for (const typed of b.typed) assert.deepEqual(rows.find(({ id }) => id === typed.id), { ...rows.find(({ id }) => id === typed.id), ...typed });
      const again = await importAnswering(b.id, b.bank.id, csv(FILE));
      assert.deepEqual([again.asked, again.result.importedIds], [[], []]);
      assert.equal((await txService.list(b.id)).length, 10);
    });

    const spend = { amount: 35, date: "2026-06-08", type: "expense" as const, category: "Office" };
    const ROW = "Date,Amount\n2026-06-10,-35.00";

    it("offers a payment in the account first, then the one with no account", async () => {
      const b = await books();
      await txService.create(b.id, { ...spend, date: "2026-06-10" });
      await txService.create(b.id, { ...spend, accountId: b.bank.id });
      const { asked } = await importAnswering(b.id, b.bank.id, csv(ROW), ["unassigned"]);
      assert.deepEqual(asked, ["payment", "unassigned"]);
      assert.equal((await b.read()).bank, 930);
      const first = await books();
      const loose = await txService.create(first.id, { ...spend, date: "2026-06-10" });
      await txService.create(first.id, { ...spend, accountId: first.bank.id });
      assert.deepEqual((await importAnswering(first.id, first.bank.id, csv(ROW), ["payment"])).asked, ["payment"]);
      assert.equal((await txService.getById(first.id, loose.id))?.accountId, null);
    });

    it("does not ask about another amount, direction or week, or a row already imported", async () => {
      const b = await books();
      await txService.create(b.id, { ...spend, amount: 35.01 });
      await txService.create(b.id, { ...spend, type: "income" });
      await txService.create(b.id, { ...spend, date: "2026-06-04" });
      await importAnswering(b.id, null, csv("Date,Amount,Notes\n2026-06-10,-35.00,Other shop"));
      assert.equal((await review(b.id, b.bank.id, csv(ROW))).questions, undefined);
    });

    it("says why when the balance would be wrong, and matches once the date is changed", async () => {
      const cases = [
        { reason: /Bank opened on 01\/05\/2026, between the two dates/, date: "2026-04-29", row: "2026-05-02", prepare: async () => {} },
        { reason: /Bank opened on 01\/05\/2026, between the two dates/, date: "2026-05-02", row: "2026-04-29", prepare: async () => {} },
        {
          reason: /Bank is reconciled through 09\/06\/2026, so a payment on 08\/06\/2026 cannot be added/, date: "2026-06-08", row: "2026-06-10",
          prepare: (b: Awaited<ReturnType<typeof books>>) =>
            accountsService.reconcile(b.id, b.bank.id, { statementDate: "2026-06-09", statementBalance: 1000 }),
        },
      ];
      for (const { reason, date, row, prepare } of cases) {
        const b = await books();
        const typed = await txService.create(b.id, { ...spend, date });
        await prepare(b);
        const rows = csv(`Date,Amount\n${row},-35.00`);
        const { questions = [] } = await review(b.id, b.bank.id, rows);
        assert.match(questions[0].options[0].blocked ?? "", reason);
        await assert.rejects(importAnswering(b.id, b.bank.id, rows, ["unassigned"]), reason);
        assert.deepEqual([(await b.read()).bank, (await txService.getById(b.id, typed.id))?.accountId], [1000, null]);
        await txService.update(b.id, typed.id, { date: row });
        await importAnswering(b.id, b.bank.id, rows, ["unassigned"]);
        assert.equal((await b.read()).bank, row < "2026-05-01" ? 1000 : 965);
        assert.equal((await txService.list(b.id)).length, 1);
        const bank = await accountsService.assertInWorkspace(b.id, b.bank.id);
        assert.equal(await accountsService.balanceAt(bank, "2026-06-09"), row === "2026-05-02" ? 965 : 1000);
      }
    });

    it("counts a payment that joins a card as a purchase on it", async () => {
      const b = await books();
      const card = await b.account("Card", 300, true);
      await debtsService.create(b.id, {
        name: "Barclaycard", debtType: "credit_card", currentBalance: 300, financialAccountId: card.id, paymentsInTransactions: true,
      });
      await txService.create(b.id, spend);
      await txService.create(b.id, { ...spend, amount: 100, category: "Card", accountId: b.bank.id });
      const { asked } = await importAnswering(
        b.id, card.id, csv("Date,Amount\n2026-06-10,-35.00\n2026-06-10,100.00"), ["unassigned", "side"],
      );
      assert.deepEqual(asked, ["unassigned", "side"]);
      assert.equal((await b.read()).expenses, 35);
    });
  });

  it("saves the original currency, amount and fee from a file", async () => {
    const b = await books();
    await importAnswering(b.id, b.wise.id, csv(REVOLUT));
    await importAnswering(b.id, b.bank.id, csv(WISE));
    const paid = await db.select().from(transactions).where(eq(transactions.workspaceId, b.id));
    const wise = paid.find((row) => row.accountId === b.bank.id && row.type === "expense")!;
    assert.deepEqual(
      [wise.amount, wise.originalCurrency, wise.originalAmount, wise.feeAmount], ["396.46", "USD", "500.0000", "2.14"],
    );
    const revolut = paid.find((row) => row.accountId === b.wise.id && row.type === "expense")!;
    assert.deepEqual([revolut.amount, revolut.feeAmount], ["396.46", null]);
  });
});
