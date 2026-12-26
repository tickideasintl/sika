# Sika

Self-hosted personal and business finance. Giving is a third money type, peer of income and expense. Isolation is by Workspace, not by person.

## Language

**Workspace**:
A set of books — personal or business. Every Transaction, Budget, Debt, and other money record belongs to one Workspace. That is the isolation identity of the books.
_Avoid_: account, ledger (as the isolation key), “the owner’s data”

**Owner**:
A role on a Workspace: created it, can invite, export, and destroy it. Not the identity of the rows inside it.
_Avoid_: user, account holder, ledger identity

**Member**:
A person with a role on a Workspace (owner, editor, or viewer). They act as themselves on those books, not as the Owner.
_Avoid_: user, actor, collaborator, guest

**Member setting**:
A preference or read-state that belongs to one Member in one Workspace (onboarding, notification read-state, push and email prefs). Isolated by Member and Workspace together, not by Workspace alone.
_Avoid_: user preference, account setting

**VAT amount**:
The part of a Transaction's amount that is paid over to HMRC or reclaimed. Empty means nobody has checked; zero means there is none. VAT that cannot be reclaimed is a cost, not a VAT amount.
_Avoid_: tax, net amount

**Amount without VAT**:
What a Transaction counts for in Reports, Budgets, projected income, safe to spend, and money set aside for giving: its amount less its VAT amount, where not checked counts as none. Account balances, matching, and what is still to pay use the full amount.
_Avoid_: net amount (a net deposit is income after deductions), ex-VAT

**Refund**:
A Transaction marked as undoing money that moved the other way. Money back from a supplier lowers spending, and money paid back to a Client lowers income, in the category of what it undoes and on the day it moved. Its type is still the direction the money moved, so account balances and matching do not change.
_Avoid_: credit note (which is an Invoice), negative expense, reversal

**HMRC payment**:
A Transaction that settles VAT with HMRC, in either direction. All of it is VAT, so it counts as neither income nor spending, and it belongs to no Client or Project.
_Avoid_: VAT bill, tax expense, VAT income

**Invoice**:
A record that an invoice was sent to a customer or received from a supplier, kept so its VAT counts on the right day. A sent one can be linked to a Client, through its Project when it has one. It also decides which Project or Client its Matched payments count for. It is not a Transaction, and never income, spending, or money owed in any other figure. Sika does not make or send invoices.
_Avoid_: bill, sale, receivable

**Matched payment**:
The part of a Transaction that goes towards an Invoice, which then decides the VAT in it and where it counts: on the Invoice's Project, or for its Client when it is on none. Anything on no Invoice counts where the Transaction itself is. One Transaction can be on several Invoices, and one Invoice can have several. Sika suggests as much as fits, and a person can lower it.
_Avoid_: allocation, settlement (which is Recurring money)

**Recharge**:
Your own cost charged on to a Client, so their bill carries VAT whether or not you paid any. Sika calls the choice plus VAT.
_Avoid_: rebill (which covers a Disbursement too), markup

**Disbursement**:
Something a Client was responsible for paying, which you paid for them and pass on at exactly what it cost, with no VAT added or reclaimed. Sika calls the choice no VAT.
_Avoid_: expense, recharge

**Credit note**:
An Invoice that reduces an earlier one, never by more than it. Its own matched payments are refunds, and its VAT comes off on the day each one moved. Any part with no refund comes off on the credit note's own date. The part of a sent one that a person says is for costs billed to the Client lowers what they owe, unless it was paid back.
_Avoid_: negative invoice, refund (which is the Transaction)

**VAT quarter**:
Three months of VAT that one return covers. Its figure is worked out again each time and is never locked.
_Avoid_: calendar quarter, period

**Net worth**:
What a Workspace has less what it owes today: account balances, investments, and loans given, less debts and VAT owed to HMRC. A VAT refund due counts as something it has. VAT comes from cleared payments, never invoices.
_Avoid_: net position, balance, equity

**Project**:
A job with a price: what is sold, what it is expected to cost, and the Transactions attached to it. It holds a plan, never money of its own. A Transaction is on a Project or has a Client, never both; the Project names the Client. Its Matched payments can still count elsewhere.
_Avoid_: job, order, deal, stock

**Project cost**:
One thing a Project pays for, with a planned amount that may be zero. A partner is a Project cost with a fixed amount, a share of the profit, or both.
_Avoid_: line, budget, expense (which is the Transaction)

**Expected profit**:
What a Project will leave once everything is received and paid, before VAT. Received less spent is only what has moved so far, and is not profit.
_Avoid_: profit so far, margin (which is a percentage)

**Recurring money**:
A schedule of expected income, expense, or giving on a day of the month. It is not a Transaction.
_Avoid_: outgoing, recurring outgoing, bill (as the record)

**Recurring money occurrence**:
One month-specific expectation derived from Recurring money. A projected occurrence reflects the current schedule; a recorded occurrence is a stable snapshot. It is settled only by matching Transactions.
_Avoid_: draft, payment, Transaction
