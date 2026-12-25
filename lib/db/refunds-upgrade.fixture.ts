/** Adds what BOOKS_FROM_1_3_0 leaves out: accounts, budgets, money set aside for giving, and payments that look like refunds. */
export const REFUNDS_FROM_1_4_0 = `
  insert into financial_accounts (id, user_id, workspace_id, name, account_class, account_type, currency, opening_balance, opening_date)
    values ('bank', 'u', 'w', 'Bank', 'asset', 'checking', 'GBP', 5000, '2026-04-01');
  insert into budgets (id, user_id, workspace_id, category, amount, period, start_date, end_date, type)
    values ('spend', 'u', 'w', 'Shopping', 100, 'monthly', '2026-06-01', '2026-06-30', 'expense'),
           ('earn', 'u', 'w', 'Refunds', 50, 'monthly', '2026-06-01', '2026-06-30', 'income');
  insert into transactions (id, user_id, workspace_id, account_id, amount, date, type, category, payee, notes, status, vat_amount)
    values ('bought', 'u', 'w', 'bank', 50, '2026-05-03', 'expense', 'Shopping', 'Amazon', null, 'reconciled', 8.33),
           ('money-back', 'u', 'w', 'bank', 20, '2026-06-02', 'income', 'Refunds', 'Amazon', 'Refund for the lamp', 'reconciled', 3.33),
           ('sale', 'u', 'w', 'bank', 900, '2026-06-05', 'income', 'Sales', 'Juno Cafe', null, 'cleared', 150),
           ('paid-back', 'u', 'w', 'bank', 90, '2026-06-20', 'expense', 'Refunds', 'Juno Cafe', 'Refund', 'cleared', 15),
           ('gift', 'u', 'w', 'bank', 30, '2026-06-21', 'giving', 'Tithe', 'Church', null, 'cleared', null);
  insert into allocation_plan_versions (id, user_id, workspace_id, name, effective_date, income_basis)
    values ('plan', 'u', 'w', 'Plan', '2026-06-01', 'net');
  insert into allocation_buckets (id, workspace_id, plan_version_id, key, name, basis_points, sort_order, is_tithe, is_giving_reserve)
    values ('tithe', 'w', 'plan', 'tithe', 'Tithe', 1000, 0, true, true);
  insert into income_allocations (id, workspace_id, source_transaction_id, plan_version_id, bucket_id, entry_type, amount_minor, currency,
      basis_points_applied, linked_giving_transaction_id, effective_date)
    values ('set-aside', 'w', 'sale', 'plan', 'tithe', 'allocation', 7500, 'GBP', 1000, null, '2026-06-05'),
           ('given', 'w', 'sale', 'plan', 'tithe', 'fulfillment', -3000, 'GBP', 1000, 'gift', '2026-06-21');
`;
