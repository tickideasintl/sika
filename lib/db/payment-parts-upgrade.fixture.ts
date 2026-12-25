/** Books as 1.3.0 could leave them: every way a payment and its invoice can agree or disagree. */
export const BOOKS_FROM_1_3_0 = `
  insert into users (id, name, email) values ('u', 'Upgrade', 'parts-upgrade@example.com');
  insert into workspaces (id, user_id, name, type, currency, vat_start_date, vat_basis)
    values ('w', 'u', 'w', 'business', 'GBP', '2026-04-01', 'invoices');
  insert into clients (id, user_id, workspace_id, name) values ('juno', 'u', 'w', 'Juno Cafe'), ('elm', 'u', 'w', 'Elm Studio');
  insert into projects (id, user_id, workspace_id, name, client_id)
    values ('menus', 'u', 'w', 'Cafe menus', 'juno'), ('signs', 'u', 'w', 'Shop signs', 'elm');
  insert into project_costs (id, workspace_id, project_id, cost_group, name, planned_amount)
    values ('print', 'w', 'menus', 'production', 'Printing', 300), ('refunds', 'w', 'menus', 'other', 'Refunds', 0);
  insert into transactions (id, user_id, workspace_id, amount, date, type, category, client_id, project_id, project_cost_id, vat_amount,
      rebill_vat_mode, rebill_vat_rate_basis_points, original_currency, original_amount, fee_amount)
    values ('cost', 'u', 'w', 200, '2026-05-01', 'expense', 'Travel', 'juno', null, null, 0, 'plus', 2000, null, null, null),
           ('cost-elm', 'u', 'w', 80, '2026-05-01', 'expense', 'Travel', 'elm', null, null, null, null, null, null, null, null),
           ('both', 'u', 'w', 1900, '2026-05-20', 'income', 'Sales', null, 'menus', null, 316.66, null, null, null, null, null),
           ('tagged', 'u', 'w', 30, '2026-05-21', 'income', 'Sales', 'juno', null, null, 5, null, null, null, null, null),
           ('untagged', 'u', 'w', 40, '2026-05-22', 'income', 'Sales', null, null, null, 6.67, null, null, null, null, null),
           ('moved', 'u', 'w', 100, '2026-05-23', 'income', 'Sales', null, 'signs', null, 16.67, null, null, null, null, null),
           ('two', 'u', 'w', 610, '2026-05-24', 'income', 'Sales', null, 'menus', null, 100, null, null, 'USD', 760.5, 10),
           ('printer', 'u', 'w', 120, '2026-05-25', 'expense', 'Costs', null, 'menus', 'print', 20, null, null, null, null, null),
           ('misfiled', 'u', 'w', 60, '2026-05-26', 'expense', 'Costs', null, 'menus', 'refunds', 10, null, null, null, null, null),
           ('back', 'u', 'w', 50, '2026-06-03', 'expense', 'Refunds', null, 'menus', 'refunds', 8.33, null, null, null, null, null),
           ('back-elm', 'u', 'w', 15, '2026-06-04', 'expense', 'Refunds', 'elm', null, null, 2.5, null, null, null, null, null);
  insert into invoices (id, workspace_id, direction, project_id, project_cost_id, client_id, party, number, issue_date, vat_date, amount, vat_amount,
      credits_invoice_id, billed_costs_amount)
    values ('i-menus', 'w', 'sent', 'menus', null, null, 'Juno Cafe', '1', '2026-05-10', '2026-05-10', 1700, 283.33, null, null),
           ('i-costs', 'w', 'sent', null, null, 'juno', 'Juno Cafe', '2', '2026-05-10', '2026-05-10', 270, 45, null, null),
           ('i-more', 'w', 'sent', 'menus', null, null, 'Juno Cafe', '3', '2026-05-10', '2026-05-10', 1200, 200, null, null),
           ('i-extra', 'w', 'sent', 'menus', null, null, 'Juno Cafe', '4', '2026-05-10', '2026-05-10', 300, 50, null, null),
           ('i-nobody', 'w', 'sent', null, null, null, 'Someone', '5', '2026-05-10', '2026-05-10', 60, 10, null, null),
           ('i-elm', 'w', 'sent', null, null, 'elm', 'Elm Studio', '6', '2026-05-10', '2026-05-10', 96, 16, null, null),
           ('i-print', 'w', 'received', 'menus', 'print', null, 'Printer', 'P1', '2026-05-10', '2026-05-10', 180, 30, null, null),
           ('n-menus', 'w', 'sent', 'menus', null, null, 'Juno Cafe', 'CN-1', '2026-06-01', '2026-06-01', 120, 20, 'i-menus', 20),
           ('n-elm', 'w', 'sent', null, null, 'elm', 'Elm Studio', 'CN-2', '2026-06-01', '2026-06-01', 24, 4, 'i-elm', 24);
  insert into invoice_payments (invoice_id, transaction_id, workspace_id, amount)
    values ('i-menus', 'both', 'w', 1700), ('i-costs', 'both', 'w', 200), ('i-costs', 'tagged', 'w', 30), ('i-costs', 'untagged', 'w', 40),
           ('i-more', 'moved', 'w', 100), ('i-more', 'two', 'w', 300), ('i-extra', 'two', 'w', 300), ('i-print', 'printer', 'w', 120),
           ('i-print', 'misfiled', 'w', 60), ('n-menus', 'back', 'w', 50), ('n-elm', 'back-elm', 'w', 15);
`;
