import type pg from "pg";

/**
 * Client totals read the VAT choice on billed costs, which a database from before
 * migration 0056 does not have. It borrows empty columns while the figures are read, and
 * gives them back before anything is compared or migrated.
 */
export async function withBilledCostVat<Result>(client: pg.Client, read: () => Promise<Result>): Promise<Result> {
  const tables = ["transactions", "recurring_outgoings", "recurring_money_drafts"];
  for (const table of tables) {
    await client.query(`alter table ${table} add column rebill_vat_mode text, add column rebill_vat_rate_basis_points integer`);
  }
  try {
    return await read();
  } finally {
    for (const table of tables) {
      await client.query(`alter table ${table} drop column rebill_vat_mode, drop column rebill_vat_rate_basis_points`);
    }
  }
}
