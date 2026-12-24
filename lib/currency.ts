import { isSupportedCurrency, SUPPORTED_CURRENCIES } from "@sika/core/money";
import { getBoundWorkspace } from "./workspace-runtime";

export { DEFAULT_CURRENCY, isSupportedCurrency, SUPPORTED_CURRENCIES } from "@sika/core/money";

/** "GBP (British Pound)", or just the code for one Sika does not offer. */
export function currencyLabel(code: string) {
  const label = SUPPORTED_CURRENCIES.find((currency) => currency.code === code)?.label;
  return label ? `${code} (${label})` : code;
}

/** What to offer when choosing: the supported list, plus one a workspace already has. */
export function currencyChoices(current: string): readonly { code: string; label: string }[] {
  return isSupportedCurrency(current)
    ? SUPPORTED_CURRENCIES
    : [{ code: current, label: "Current currency" }, ...SUPPORTED_CURRENCIES];
}

export function getStoredWorkspaceCurrency() {
  // Kept for existing formatters: currency follows this tab, not shared storage.
  return getBoundWorkspace()?.currency ?? null;
}
