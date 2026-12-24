import type pg from "pg";

/**
 * Client totals read the VAT choice on billed costs, which a database from before
 * migration 0056 does not have, and the invoices from 0055. It borrows empty columns and
 * tables while the figures are read, and gives them back before anything is compared or
 * migrated.
 */
export async function withBilledCostVat<Result>(client: pg.Client, read: () => Promise<Result>): Promise<Result> {
  const tables = ["transactions", "recurring_outgoings", "recurring_money_drafts"];
  for (const table of tables) {
    await client.query(`alter table ${table} add column rebill_vat_mode text, add column rebill_vat_rate_basis_points integer`);
  }
  const { rows: [{ lacks_invoices: lacksInvoices }] } = await client.query("select to_regclass('invoices') is null as lacks_invoices");
  if (lacksInvoices) {
    await client.query(`
      create table invoices (id text, direction text, credits_invoice_id text, amount numeric, vat_amount numeric);
      create table invoice_payments (invoice_id text, transaction_id text, workspace_id text, amount numeric);
    `);
  }
  try {
    return await read();
  } finally {
    if (lacksInvoices) await client.query("drop table invoice_payments, invoices");
    for (const table of tables) {
      await client.query(`alter table ${table} drop column rebill_vat_mode, drop column rebill_vat_rate_basis_points`);
    }
  }
}
