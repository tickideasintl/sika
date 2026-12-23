import { getBoundWorkspace } from "./workspace-runtime";

export { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from "@sika/core/money";

export function getStoredWorkspaceCurrency() {
  // Kept for existing formatters: currency follows this tab, not shared storage.
  return getBoundWorkspace()?.currency ?? null;
}
