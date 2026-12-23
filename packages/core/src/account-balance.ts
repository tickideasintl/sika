import type { AccountClass } from "./schemas";

export type { AccountClass } from "./schemas";

/**
 * Apply movements expressed from an asset account's point of view.
 *
 * Income and incoming transfers are positive; expenses, giving, and outgoing
 * transfers are negative. Liability balances represent the positive amount
 * owed, so the same movement has the inverse effect there.
 */
export function calculateAccountBalance(
  openingBalance: number,
  accountClass: AccountClass,
  naturalMovementDelta: number,
) {
  return (
    openingBalance +
    (accountClass === "asset" ? naturalMovementDelta : -naturalMovementDelta)
  );
}

export function calculateAccountBalanceMinor(
  openingBalanceMinor: number,
  accountClass: AccountClass,
  naturalMovementDeltaMinor: number,
) {
  if (!Number.isSafeInteger(openingBalanceMinor) || !Number.isSafeInteger(naturalMovementDeltaMinor)) {
    throw new RangeError("Invalid minor-unit amount");
  }
  const balance = calculateAccountBalance(openingBalanceMinor, accountClass, naturalMovementDeltaMinor);
  if (!Number.isSafeInteger(balance)) throw new RangeError("Account balance is too large");
  return balance;
}

export function calculateNetPositionMinor(
  accounts: readonly { accountClass: AccountClass; balanceMinor: number }[],
) {
  const total = accounts.reduce((sum, { accountClass, balanceMinor }) => {
    if (!Number.isSafeInteger(balanceMinor)) throw new RangeError("Invalid minor-unit amount");
    return sum + (accountClass === "asset" ? BigInt(balanceMinor) : -BigInt(balanceMinor));
  }, BigInt(0));
  const position = Number(total);
  if (!Number.isSafeInteger(position)) throw new RangeError("Net position is too large");
  return position;
}
