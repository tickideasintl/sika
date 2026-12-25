import type pg from "pg";

/**
 * Client totals read the VAT choice on billed costs, which a database from before
 * migration 0056 does not have, the invoices from 0055 with what 0057 adds to them, and the
 * projects from 0053. It borrows empty columns and tables while the figures are read, and gives them back before anything is compared or
 * migrated.
 */
export async function withBilledCostVat<Result>(client: pg.Client, read: () => Promise<Result>): Promise<Result> {
  const tables = ["transactions", "recurring_outgoings", "recurring_money_drafts"];
  for (const table of tables) {
    await client.query(`alter table ${table} add column rebill_vat_mode text, add column rebill_vat_rate_basis_points integer`);
  }
  const { rows: [{ lacks_invoices: lacksInvoices, lacks_projects: lacksProjects }] } = await client.query(
    "select to_regclass('invoices') is null as lacks_invoices, to_regclass('projects') is null as lacks_projects",
  );
  if (lacksProjects) await client.query("create table projects (id text, client_id text)");
  if (lacksInvoices) {
    await client.query(`
      create table invoices (
        id text, workspace_id text, direction text, project_id text, client_id text, number text, issue_date date,
        credits_invoice_id text, amount numeric, vat_amount numeric, created_at timestamptz
      );
      create table invoice_payments (invoice_id text, transaction_id text, workspace_id text, amount numeric);
    `);
  }
  await client.query("alter table invoices add column billed_costs_amount numeric");
  try {
    return await read();
  } finally {
    await client.query("alter table invoices drop column billed_costs_amount");
    if (lacksInvoices) await client.query("drop table invoice_payments, invoices");
    if (lacksProjects) await client.query("drop table projects");
    for (const table of tables) {
      await client.query(`alter table ${table} drop column rebill_vat_mode, drop column rebill_vat_rate_basis_points`);
    }
  }
}
