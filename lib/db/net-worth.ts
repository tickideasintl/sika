import * as investmentsService from "./investments";
import * as loansService from "./loans-given";
import * as debtsService from "./debts-credits";
import * as financialAccountsService from "./financial-accounts";
import { formatUtcDate } from "./helpers";
import { getVatInNetWorth } from "./vat";

export async function getNetWorthSummary(workspaceId: string) {
  const [investments, loans, debts, accounts, vat] = await Promise.all([
    investmentsService.getSummary(workspaceId),
    loansService.getSummary(workspaceId),
    debtsService.getSummary(workspaceId),
    financialAccountsService.list(workspaceId),
    getVatInNetWorth(workspaceId, formatUtcDate(new Date())),
  ]);

  const accountAssets = accounts
    .filter((account) => account.accountClass === "asset")
    .reduce((sum, account) => sum + account.currentBalance, 0);
  const accountLiabilities = accounts
    .filter((account) => account.accountClass === "liability")
    .reduce((sum, account) => sum + account.currentBalance, 0);
  const vatOwed = Math.max(vat?.owed ?? 0, 0);
  const vatRefundDue = Math.max(-(vat?.owed ?? 0), 0);
  const assets = investments.totalCurrentValue + loans.totalOutstanding + accountAssets + vatRefundDue;
  const liabilities = debts.netWorthBalance + accountLiabilities + vatOwed;
  const netWorth = assets - liabilities;

  return {
    assets,
    liabilities,
    netWorth,
    investmentsValue: investments.totalCurrentValue,
    loansReceivable: loans.totalOutstanding,
    accountAssets,
    accountLiabilities,
    debtsOwed: debts.netWorthBalance,
    vat,
    accountCount: accounts.length,
    investmentCount: investments.count,
    loanCount: loans.count,
    debtCount: debts.count,
  };
}
