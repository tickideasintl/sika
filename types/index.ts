export type TransactionType = 'expense' | 'giving' | 'income'
export type TransactionStatus = 'pending' | 'cleared' | 'reconciled'

export interface Transaction {
  _id: string
  userId: string
  amount: number
  date: string
  type: TransactionType
  account_id: string | null
  status: TransactionStatus
  category: string
  notes?: string
  receiptStorageId?: string
  createdAt: number
  updatedAt: number
}

export interface ApiCurrencyStatus {
  currency: string
  /** True once the workspace holds money records. */
  locked: boolean
  /** Other currencies still on its accounts or giving reserves. */
  mismatched: string[]
  /** Original currencies of payments, which the workspace cannot be changed to. */
  usedInPayments: string[]
}

export type FinancialAccountClass = 'asset' | 'liability'
export type FinancialAccountType =
  | 'checking'
  | 'savings'
  | 'cash'
  | 'credit_card'
  | 'loan'
  | 'other'

export interface ApiFinancialAccount {
  id: string
  name: string
  account_class: FinancialAccountClass
  account_type: FinancialAccountType
  currency: string
  opening_balance: number
  opening_date: string
  current_balance: number
  projected_balance: number
  reconciled_balance: number | null
  reconciled_at: string | null
  is_active: boolean
}

export interface ApiAccountTransfer {
  id: string
  from_account_id: string
  to_account_id: string
  amount: number
  date: string
  notes: string | null
  created_at: string | null
}

export interface ApiTransactionImportProfile {
  id: string
  name: string
  account_id: string
  mapping: Partial<Record<string, string | null>>
  updated_at: string
}

export interface ApiTransactionRule {
  id: string
  name: string
  match_field: 'payee' | 'notes'
  match_value: string
  transaction_type: TransactionType | null
  category: string | null
  tags: string[]
  client_id: string | null
  mark_reviewed: boolean
  is_active: boolean
  priority: number
}

export interface Category {
  _id: string
  userId: string
  name: string
  type: TransactionType
  color: string
  icon?: string
  isDefault: boolean
  createdAt: number
}

export interface Budget {
  _id: string
  userId: string
  category: string
  amount: number
  period: 'monthly' | 'quarterly' | 'yearly'
  startDate: string
  endDate: string
  type: TransactionType
  isActive: boolean
  createdAt: number
  updatedAt: number
}

export interface ReceiptData {
  amount: number
  date: string
  vendor: string
  confidence: number
}

export interface ApiTransaction {
  id: string
  amount: number
  gross_income_amount?: number | null
  /** What was sent or received, when it was not the workspace currency. */
  original_currency: string | null
  original_amount: number | null
  /** Already included in `amount`. */
  fee_amount: number | null
  /** Workspace currency per unit of the original, without the fee. Worked out, never stored. */
  exchange_rate: number | null
  /** VAT inside `amount` to pay over or reclaim. Null means not checked; 0 means none. */
  vat_amount: number | null
  /** A payment to or from HMRC for VAT, so all of it is VAT. */
  vat_settlement: boolean
  date: string
  /** The way the money moved. */
  type: TransactionType
  /** It undoes money that moved the other way, and counts below zero in that money's category. */
  is_refund: boolean
  account_id: string | null
  status: TransactionStatus
  needs_review: boolean
  assigned_to_user_id: string | null
  reviewed_at: string | null
  reviewed_by_user_id: string | null
  category: string
  payee: string | null
  /** Never set together with a project, whose client is the project's own. */
  client_id: string | null
  project_id: string | null
  /** What it was for on the project. Null on income means the client paid. */
  project_cost_id: string | null
  /** How VAT works on the client's bill for an expense tagged to them. Null means nobody has chosen. */
  rebill_vat_mode: RebillVatMode | null
  rebill_vat_rate_basis_points: number | null
  giving_recipient_id: string | null
  giving_designation_id: string | null
  notes: string | null
  tags: string[]
  receipt_url: string | null
  created_at: string | null
}

export type ProjectStatus = 'active' | 'finished' | 'cancelled'
export type ProjectCostGroup = 'samples' | 'production' | 'shipping' | 'partners' | 'other'
/** How a price was quoted. "amount" is a bill that is part VAT, and is only for costs. */
export type ProjectVatMode = 'none' | 'plus' | 'included' | 'amount'

export interface ApiProjectProduct {
  id: string
  name: string
  quantity: number
  /** As typed. Null until a price is agreed. */
  unit_price: number | null
  vat_mode: ProjectVatMode
  vat_rate_basis_points: number | null
}

export interface ApiProjectCost {
  id: string
  group: ProjectCostGroup
  name: string
  /** As typed: per unit on a product's row, the fixed amount for a partner, otherwise the whole amount. */
  planned_amount: number
  product_id: string | null
  /** Set together when the price is in another currency. */
  planned_currency: string | null
  /** Workspace currency expected for one unit of the planned currency. */
  planned_rate: number | null
  vat_mode: ProjectVatMode
  vat_rate_basis_points: number | null
  planned_vat_amount: number | null
  share_basis_points: number
  is_final: boolean
}

export interface ApiProjectPayment {
  id: string
  type: TransactionType
  /** What it was for. Null on income means the client paid. */
  cost_id: string | null
  /** The part that counts here. */
  amount: number
  whole_amount: number
  /** How much of the part is here because the payment is, and not because an invoice is. */
  own_amount: number
  original_currency: string | null
  original_amount: number | null
  fee_amount: number | null
  /** Null means not checked. */
  vat_amount: number | null
  vat_settlement: boolean
  date: string
  payee: string | null
  category: string
  notes: string | null
  status: TransactionStatus
  is_refund: boolean
}

export interface ApiProject {
  id: string
  name: string
  client_id: string | null
  client_name: string | null
  status: ProjectStatus
  notes: string | null
  products: ApiProjectProduct[]
  costs: ApiProjectCost[]
  /** Newest first. */
  payments: ApiProjectPayment[]
}

/** What the forms on a project start with, from the last payments like it. */
export interface ApiProjectDefaults {
  /** Where the last cost was paid from. */
  account_id: string | null
  /** Where a client last paid into. Suppliers are often paid from another account. */
  sale_account_id?: string
  categories: Partial<Record<ProjectCostGroup | 'sale', string>>
}

/** One project in a list. Amounts leave VAT out unless their name says otherwise. */
export interface ApiProjectSummary {
  id: string
  name: string
  client_id: string | null
  client_name: string | null
  status: ProjectStatus
  /** False until everything being sold has a price, so there is no profit to show. */
  is_priced: boolean
  sale: number
  expected_cost: number
  expected_profit: number
  received_less_spent: number
  agreed_with_vat: number
  received_with_vat: number
  client_to_pay_with_vat: number
  client_to_pay_vat: number
  you_to_pay_with_vat: number
  you_to_pay_vat: number
  /** How its first product was priced, which is where that client's next price starts. */
  price_vat: { mode: ProjectVatMode; rate_basis_points: number | null } | null
}

/** A payment that is not on a project and could join one. */
export interface ApiAttachablePayment {
  id: string
  type: TransactionType
  /** The part that would move. Money on an invoice stays where the invoice is. */
  amount: number
  whole_amount: number
  original_currency: string | null
  original_amount: number | null
  fee_amount: number | null
  vat_amount: number | null
  date: string
  payee: string | null
  category: string
  client_name: string | null
  is_refund: boolean
}

/** The parts of a payment needed to record its VAT. */
export type ApiVatPayment = Pick<
  ApiTransaction,
  | 'id' | 'amount' | 'original_currency' | 'original_amount' | 'fee_amount' | 'exchange_rate'
  | 'vat_amount' | 'vat_settlement' | 'date' | 'type' | 'is_refund' | 'category' | 'payee' | 'client_id' | 'project_id'
  | 'rebill_vat_mode' | 'rebill_vat_rate_basis_points'
>

export type VatBasis = 'invoices' | 'payments'

/** A VAT quarter. Amounts are how much, except `owed`, which is below zero when HMRC owes you. */
export interface ApiVatQuarter {
  start: string
  end: string
  /** When the return and the payment are normally due. */
  due: string
  owed: number
  sales_invoiced: number
  /** VAT in money received with no invoice, or before it. */
  sales_paid: number
  costs_invoiced: number
  costs_paid: number
}

/** Something that counts towards a VAT quarter. */
export interface ApiVatPiece {
  date: string
  /** Below zero when it is reclaimed, or takes VAT off a sale. */
  owed: number
  /** "early" is money received before its invoice, and "refund" is money paid back for a credit note. */
  source: 'invoice' | 'credit' | 'refund' | 'early' | 'payment'
  name: string
  invoice_id: string | null
  invoice_number: string | null
  /** Someone marked the payment as a refund. */
  is_refund: boolean
  /** The invoice's VAT counts on another day than the one written on it. */
  other_day: boolean
}

/** Roughly what to set aside for HMRC, from what counts on or after `start_date`. */
export interface ApiVatPosition {
  start_date: string
  /** Null until the owner says how they account for VAT. Payments apply meanwhile. */
  basis: VatBasis | null
  opening: number
  paid_to_hmrc: number
  received_from_hmrc: number
  /** Below zero when HMRC owes the business. */
  owed: number
  /** The part of `owed` on invoices that clients have not paid yet. */
  awaiting_payment: number
  /** Oldest first. */
  quarters: ApiVatQuarter[]
  unchecked_count: number
  /** The newest unchecked payments. There can be more than are listed. */
  unchecked: ApiUncheckedPayment[]
  /** VAT in projects that has not counted yet, or null with no projects. */
  projects: { to_receive: number; to_reclaim: number } | null
  /** False once VAT is recorded on a payment, a project price or an invoice. */
  can_turn_off: boolean
}

export interface ApiUncheckedPayment extends ApiVatPayment {
  /** What invoices already cover of it, and the VAT in that. */
  invoiced_amount: number
  invoiced_vat: number
  /** An unpaid invoice, or a credit note, it may be for. */
  invoice: { id: string; number: string; credits_invoice_id: string | null } | null
}

// ─── Invoices ────────────────────────────────────────────────────────────────

export type InvoiceDirection = 'sent' | 'received'

/** A payment that is on an invoice, or could be. */
export interface ApiInvoicePayment {
  id: string
  type: TransactionType
  amount: number
  fee_amount: number | null
  /** Null means not checked. */
  vat_amount: number | null
  date: string
  payee: string | null
  category: string
  client_id: string | null
  client_name: string | null
  project_id: string | null
  project_cost_id: string | null
  is_refund: boolean
}

/** An invoice, kept only for when its VAT counts. What is paid is worked out from its payments. */
export interface ApiInvoice {
  id: string
  direction: InvoiceDirection
  project_id: string | null
  project_name: string | null
  cost_id: string | null
  cost_name: string | null
  /** The project's client, or its own when it is on no project. Only on a sent one. */
  client_id: string | null
  client_name: string | null
  party: string
  number: string
  issue_date: string
  /** The day its VAT counts. */
  vat_date: string
  /** With VAT. */
  amount: number
  vat_amount: number
  /** The invoice a credit note reduces. */
  credits_invoice_id: string | null
  /** How much of a sent credit note is for costs billed to the client. Null when nobody has said. */
  billed_costs_amount: number | null
  /** Oldest first, with how much of each goes towards this invoice. */
  payments: (ApiInvoicePayment & {
    matched: number
    /** Whether that part counts where the invoice belongs. False when it counts wherever the payment does. */
    counts_here: boolean
  })[]
}

/** What one part of a payment is for. With no project and no client, it is on neither. */
export interface ApiPaymentPart {
  amount: number
  /** How much of it follows the payment itself, and not an invoice. */
  own_amount: number
  project_id: string | null
  project_name: string | null
  cost_name: string | null
  client_id: string | null
  client_name: string | null
  invoices: Pick<ApiInvoice, 'number' | 'credits_invoice_id'>[]
}

type ApiPlaceName = Pick<ApiPaymentPart, 'project_id' | 'project_name' | 'client_id' | 'client_name'>

/** A payment matched before parts were counted by invoice, where the two disagree about what it was for. */
export interface ApiPartCheck {
  invoice_id: string
  invoice_number: string
  transaction_id: string
  payment_amount: number
  date: string
  payee: string | null
  /** The part on the invoice. */
  amount: number
  counts_on: ApiPlaceName
  belongs_on: ApiPlaceName
}

/** An unpaid invoice or a credit note, and payments on neither that look like its own, so their VAT may count twice. */
export interface ApiDoubleCount {
  invoice_id: string
  vat: number
  payments: number
  amount: number
  payee: string
  /** The date of the payment, or of the newest. */
  date: string
}

export interface ApiInvoices {
  /** Null unless VAT counts by invoice date, which is when invoices are used at all. */
  vat: { start_date: string; quarter_ends: 0 | 1 | 2; owed: number } | null
  /** Newest first. */
  invoices: ApiInvoice[]
  double_counts: ApiDoubleCount[]
}

export interface ApiFinancialCalendarEvent {
  id: string
  source_id: string
  source: 'recurring' | 'debt'
  date: string
  title: string
  amount: number
  type: TransactionType | 'debt'
  status: 'draft' | 'partial' | 'settled' | 'overpaid' | 'scheduled'
  certainty: 'expected' | 'statement' | 'estimate'
  recorded_amount: number
  outstanding_amount: number
  href: string
}

export interface ApiNotification {
  id: string
  kind: 'due_money' | 'review_item' | 'budget_limit' | 'stale_backup'
  date: string
  title: string
  description: string
  amount: number | null
  type: TransactionType | 'debt' | null
  days_until_due: number | null
  href: string
  read_at: string | null
}

export interface ApiTransactionDocument {
  id: string
  file_name: string
  mime_type: string | null
  size_bytes: number | null
  created_at: string
  download_url: string
}

export interface ApiGivingDocumentReviewTransaction {
  id: string
  amount: number
  date: string
  category: string
  payee: string | null
  giving_recipient_name: string | null
  giving_designation_name: string | null
}

export interface ApiAnnualGivingSummary {
  year: number
  period_start: string
  period_end: string
  gift_count: number
  amount: number
  recipients: Array<{
    recipient_id: string | null
    recipient_name: string
    gift_count: number
    amount: number
    designations: Array<{
      designation_id: string | null
      designation_name: string
      gift_count: number
      amount: number
    }>
  }>
}

export interface ApiBudget {
  id: string
  category: string
  amount: number
  period: "monthly" | "quarterly" | "yearly"
  start_date: string
  end_date: string
  type: TransactionType
  is_active: boolean
  spent: number
  remaining: number
  percentage: number
  status: "ok" | "warning" | "exceeded"
}

export type GoalCategory = 'emergency_fund' | 'savings' | 'debt_payoff' | 'giving' | 'travel' | 'home' | 'education' | 'business' | 'other'

export interface ApiGoal {
  id: string
  name: string
  category: GoalCategory
  target_amount: number
  current_amount: number
  available_amount: number
  funded_amount: number
  spent_amount: number
  remaining_amount: number
  progress: number
  target_date: string | null
  funding_status: "undated" | "scheduled" | "overdue" | "complete"
  months_remaining: number | null
  monthly_contribution: number | null
  notes: string | null
  is_active: boolean
  created_at: string | null
  updated_at: string | null
}

export interface ApiGoalActivity {
  id: string
  goal_id: string
  type: "contribution" | "spending"
  amount: number
  occurred_on: string
  notes: string | null
  created_at: string
}

export interface DashboardStats {
  totalExpenses: number
  totalGivings: number
  totalIncome: number
  netBalance: number
  expensesByCategory: Record<string, number>
  givingsByCategory: Record<string, number>
  incomeByCategory: Record<string, number>
  transactionCount: number
}

export interface PeriodFilter {
  startDate: Date
  endDate: Date
  label: string
}

export interface ApiError {
  error: string
  code?: string
  status?: number
}

export interface ApiResponse<T> {
  data?: T
  error?: ApiError
}

export function isApiError(value: unknown): value is ApiError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as ApiError).error === 'string'
  )
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (isApiError(error)) {
    return error.error
  }
  if (typeof error === 'string') {
    return error
  }
  return 'An unexpected error occurred'
}

// ─── Clients / People ────────────────────────────────────────────────────────

/**
 * How a cost carried for a client comes back. `none` is the workspace's own
 * overhead; `bundled` is covered by a retainer and so expects no separate
 * recovery. See `lib/rebill.ts`.
 */
export type RebillMode = 'none' | 'at_cost' | 'fixed' | 'bundled'

/** How VAT works on the client's bill. `included` is only for a fixed price. */
export type RebillVatMode = 'none' | 'plus' | 'included'

export interface ApiClient {
  id: string
  name: string
  contact_email: string | null
  notes: string | null
  is_active: boolean
  /** Active recurring costs carried for this client. */
  service_count: number
  /** What those cost per month at the current schedule. */
  monthly_fronted: number
  /** Everything ever paid out on their behalf. */
  fronted: number
  /** Everything ever received from them. */
  received: number
  /** What the fronted costs were supposed to bring back. */
  expected_recovery: number
  /** The VAT known to be in `expected_recovery`. */
  expected_vat: number
  /** What credit notes took off `expected_recovery`, and the part of that since paid back in cash. */
  credited: number
  refunded: number
  /** The shortfall after credit notes, floored at zero. Cumulative, so timing differences wash out. */
  not_yet_recovered: number
  /** What credit notes leave you owing them, because they have already paid it. */
  owed_back: number
  /** What credit notes take off beyond everything billed to them. */
  over_credited: number
  /** Received minus fronted, without VAT once a cost has a VAT choice. Negative means they are costing you money. */
  margin: number
  /** Payments whose VAT needs a look: no choice, not checked, or reclaimed when it cannot be. */
  vat_checks: { undecided: number; unchecked: number; reclaimed: number }
  created_at: string | null
  updated_at: string | null
}

/** A credit note you sent, on its client's page. */
export interface ApiClientCredit {
  id: string
  number: string
  invoice_number: string
  date: string
  amount: number
  /** How much of it is for costs billed to them. Null when nobody has said, so it comes off nothing. */
  billed_costs_amount: number | null
  /** What was paid back for the credit note, and the part of that for costs billed to them. */
  refunded: number
  refunded_billed_costs: number
}

export interface ApiGivingDesignation {
  id: string
  name: string
  is_active: boolean
}

export interface ApiGivingRecipient {
  id: string
  name: string
  notes: string | null
  is_active: boolean
  designations: ApiGivingDesignation[]
}

export type GivingCommitmentFrequency = 'one_time' | 'monthly' | 'quarterly' | 'yearly'

export interface ApiGivingCommitment {
  id: string
  recipient_id: string
  recipient_name: string
  designation_id: string | null
  designation_name: string | null
  name: string
  amount: number
  frequency: GivingCommitmentFrequency
  start_date: string
  end_date: string | null
  notes: string | null
  is_active: boolean
  expected: number
  recorded: number
  variance: number
}

export interface ApiClientService {
  id: string
  name: string
  amount: number
  day_of_month: number
  frequency: OutgoingFrequency
  category: string | null
  vendor: string | null
  rebill_mode: RebillMode
  rebill_amount: number | null
  rebill_vat_mode: RebillVatMode | null
  rebill_vat_rate_basis_points: number | null
  /** What one cycle is expected to bring back, with VAT. Null when nothing is, or when it depends on the payment. */
  expected_per_cycle: number | null
  is_pass_through: boolean
  is_active: boolean
}

// ─── Recurring Outgoings ─────────────────────────────────────────────────────

export type OutgoingFrequency = 'monthly' | 'quarterly' | 'yearly'

export interface ApiRecurringAmountChange {
  id: string
  amount: number
  effective_from: string
  note: string | null
  created_at: string
}

export interface ApiRecurringOutgoing {
  id: string
  name: string
  amount: number
  effective_amount?: number
  type: TransactionType
  day_of_month: number
  frequency: OutgoingFrequency
  category: string | null
  payee: string | null
  client_id: string | null
  client_name: string | null
  giving_recipient_id: string | null
  giving_recipient_name: string | null
  giving_designation_id: string | null
  giving_designation_name: string | null
  rebill_mode: RebillMode
  rebill_amount: number | null
  rebill_vat_mode: RebillVatMode | null
  rebill_vat_rate_basis_points: number | null
  /** The VAT choices on months already paid. */
  paid_vat?: { rebill_vat_mode: RebillVatMode | null; rebill_vat_rate_basis_points: number | null; count: number }[]
  start_date: string | null
  end_date: string | null
  notes: string | null
  is_active: boolean
  amount_changes?: ApiRecurringAmountChange[]
  next_amount_change?: ApiRecurringAmountChange | null
  created_at: string | null
  updated_at: string | null
}

// ─── Debts & Credits ─────────────────────────────────────────────────────────

export type DebtType = 'credit_card' | 'loan' | 'mortgage' | 'overdraft' | 'other'

export interface ApiDebtCredit {
  id: string
  name: string
  debt_type: DebtType
  financial_account_id: string | null
  lender: string | null
  current_balance: number
  credit_limit: number | null
  /** APR as advertised, on an EAR basis. */
  interest_rate: number | null
  minimum_payment: number | null
  min_payment_percent: number | null
  min_payment_floor: number | null
  payment_day_of_month: number | null
  start_date: string | null
  end_date: string | null
  notes: string | null
  /** Reports leave this debt's payments out: transactions already record the spending. */
  payments_in_transactions: boolean
  is_active: boolean
  created_at: string | null
  updated_at: string | null
}

export interface ApiBalanceLog {
  id: string
  debt_id: string
  balance: number
  notes: string | null
  logged_at: string
  created_at: string | null
}

export interface ApiDebtPayment {
  id: string
  debt_id: string
  amount: number
  paid_at: string
  statement_id: string | null
  notes: string | null
  created_at: string | null
}

/** Rate implied by a statement's interest charge. Null when it cannot be derived. */
export interface ApiDerivedRate {
  period_rate_percent: number
  annualised_percent: number
  basis: number
  /** True when the basis is an opening/closing midpoint, not a printed figure. */
  estimated: boolean
  period_days: number
}

export type InterestBucketType =
  | 'purchases'
  | 'balance_transfer'
  | 'cash_advance'
  | 'promotional'
  | 'other'

/** One APR line of a statement's interest breakdown, with the rate it implies. */
export interface ApiInterestBucket {
  type: InterestBucketType
  label: string | null
  balance_subject_to_interest: number
  interest_charged: number
  apr: number | null
  rate: ApiDerivedRate | null
  rate_variance: number | null
}

export interface ApiDebtStatement {
  id: string
  debt_id: string
  period_start: string
  period_end: string
  statement_date: string
  due_date: string | null
  opening_balance: number
  closing_balance: number
  interest_charged: number
  fees_charged: number
  new_spending: number | null
  minimum_payment: number | null
  balance_subject_to_interest: number | null
  principal_paid: number | null
  interest_paid: number | null
  notes: string | null
  payments_in_period: number
  residual: number
  residual_significant: boolean
  payment_to_record: number
  advertised_apr: number | null
  rate: ApiDerivedRate | null
  /** Per-APR split; when present, interest_charged/balance_subject_to_interest are its sums. */
  interest_breakdown: ApiInterestBucket[] | null
  created_at: string | null
}

export interface ApiStatementDraft {
  period_start: string | null
  opening_balance: number
  suggested_minimum: number | null
  has_previous: boolean
}

/** Next expected payment for a debt, for the dashboard due-date panels. */
export interface ApiUpcomingDebtPayment {
  id: string
  name: string
  debt_type: DebtType
  current_balance: number
  due_date: string | null
  payment_day_of_month: number | null
  amount: number | null
  /** True when `amount` came from a statement rather than a forecast. */
  amount_is_actual: boolean
  /** Paid since the last statement closed, or this month when there is none. */
  paid_towards_next: number
  /** Nothing further owed right now; the due-date panels drop it. */
  settled: boolean
}

// ─── Loans Given ─────────────────────────────────────────────────────────────

export type LoanStatus = 'active' | 'partially_repaid' | 'fully_repaid' | 'defaulted'

/** Every interest figure for one loan, derived on read — never stored. */
export interface ApiLoanInterest {
  /** Whole monthly anniversaries reached since the loan date. */
  months_elapsed: number
  /** Charged so far, or frozen at settlement once that happened. */
  accrued_interest: number
  /** Cash received above principal; repayments settle principal first. */
  interest_paid: number
  interest_outstanding: number
  /** Principal plus outstanding interest: what clears the loan today. */
  payoff_today: number
  /** Interest had the loan run exactly to its expected payback date. */
  expected_interest: number | null
  /** Frozen total once settled; null while anything is owed. */
  final_interest: number | null
  settled_on: string | null
}

/** One monthly charge in the schedule shown to a borrower. */
export interface ApiLoanInterestMonth {
  index: number
  period_start: string
  period_end: string
  charged_on: string
  opening_balance: number
  charge: number
}

export interface ApiLoanGiven {
  id: string
  borrower_name: string
  amount: number
  /** Principal only: `amount − Σ repayments`. Interest is never folded in. */
  outstanding_balance: number
  loan_date: string
  expected_payback_date: string | null
  status: LoanStatus
  /** Rate charged to the borrower, **per month**. Null means interest-free. */
  interest_rate: number | null
  /** Date accrual froze when the loan was written off. */
  accrual_stopped_on: string | null
  notes: string | null
  created_at: string | null
  updated_at: string | null
  interest: ApiLoanInterest
}

/** A single loan with its full monthly schedule and repayment ledger. */
export interface ApiLoanGivenDetail extends ApiLoanGiven {
  interest_schedule: ApiLoanInterestMonth[]
  repayments: ApiLoanRepayment[]
}

export interface ApiLoanRepayment {
  id: string
  loan_id: string
  amount: number
  repayment_date: string
  notes: string | null
  created_at: string | null
}

// ─── Investments & Assets ────────────────────────────────────────────────────

export type InvestmentType = 'stock' | 'crypto' | 'forex' | 'property' | 'business' | 'savings' | 'other'

export type InvestmentEventType = 'return' | 'dividend' | 'sale' | 'partial_sale' | 'loss' | 'fee'

export interface ApiInvestment {
  id: string
  name: string
  investment_type: InvestmentType
  platform: string | null
  cost_basis: number
  current_value: number
  quantity: number | null
  purchase_date: string
  gain_loss: number
  gain_loss_pct: number
  notes: string | null
  is_active: boolean
  created_at: string | null
  updated_at: string | null
}

export interface ApiInvestmentEvent {
  id: string
  investment_id: string
  event_type: InvestmentEventType
  amount: number
  event_date: string
  notes: string | null
  created_at: string | null
}
