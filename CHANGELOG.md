# Changelog

All notable changes to Sika will be documented in this file.

## [Unreleased]

### Reports

- **Set when each workspace’s year ends** in Settings. This year, Last year and yearly transaction statements follow your choice. The default is December
- Workspace exports are now version 14 and include the month each workspace’s year ends

### Giving

- **Giving follows your workspace’s year.** Commitments and supporting document review open
  on that year. The annual summary and its CSV show the dates covered. If your year ends in
  February, choose 2027 for 1 March 2026 to 28 February 2027

### Debts

- **Import Capital on Tap statements** with spending across all cards, fees, and payments shown separately from points and other credits

### Refunds

- **You can mark a payment as a refund.** Money back on something you bought lowers spending
  in the category you choose, instead of counting as income. Spend £50.00 on Shopping in
  November and get £20.00 back in December, and November stays at £50.00 while December's
  Shopping goes down by £20.00
- **Money you pay back to a client works the same way in reverse.** It lowers income in the
  category you choose, instead of adding to spending
- Mark one when you add or edit a payment, when you review a bank file, or with the new
  button on each row in Transactions. The button also works on reconciled payments
- Sika suggests what a refund may be for and says why, such as an earlier payment to the same
  shop. It never marks anything itself
- **A category can go below zero** in a month with a big refund and little spending. Reports,
  budgets, and Overview then say **More refunded than spent**, or **More paid back than
  received**
- The Income and Expense filters in Transactions follow what a payment counts as, so a refund
  from a shop is under Expense. Statements still show it as money in
- Account balances, reconciliation, transfers, project profit, and the VAT you owe do not
  change when you mark a refund. The VAT page takes its VAT off costs or sales instead of
  adding it to the other side
- If you set money aside for giving, marking income as a refund puts back what was set aside
  from it, and a refund to a client lowers what is set aside. Gifts you have recorded do not
  change
- A refund marked as paid to a client is never billed back to them, with or without a credit
  note
- **No figure changes when you upgrade.** Older payments count as before until you mark them
- Workspace exports are now version 13, with which payments are refunds. Statement CSVs gain
  an `is_refund` column only when there is a refund in them

## [1.4.0] - 2026-12-25

Sika 1.4.0 lets one payment cover a project and costs you billed to a client, with each
part counted in the right place.

> ### Upgrading from 1.3.0
>
> Back up the database first (see `docs/BACKUP_AND_RESTORE.md`). Migrations run on
> startup. **No amount, date, or figure changes when you upgrade.** Coming from 1.2.0 or
> earlier, read the warnings for the versions below as well.
>
> **1. If you matched payments to invoices in 1.3.0, look at the VAT page.** It lists any
> payment that counts somewhere other than its invoice, and you choose what to do.
>
> **2. Anything that reads Sika's files.** Workspace exports are now version 12.

### One payment for more than one thing

- **One payment can now cover a project and costs you billed to the same client.** Match it
  to both invoices, and each part counts where its invoice belongs. If Juno pays £1,900.00
  for a £1,700.00 project invoice and £200.00 of costs you billed, the project shows
  £1,700.00 received, and the client's page and PDF statement show £200.00
- It also works for one payment across two projects or two clients, and for one payment to a
  supplier across two projects
- If a payment also covers another client, or part of it is not matched yet, a client's page
  and PDF statement show only their own part. The statement leaves out the payment's notes too
- It is still one payment in Transactions, Reports, account balances, and reconciliation, and
  no VAT figure changes
- Open the payment to see what each part is for. The forms say how it divides before you save
- **Matching no longer moves a whole payment onto the invoice's project.** Anything on no
  invoice stays with the project or client on the payment itself, or on neither. The same
  goes for a part you take off an invoice. A transfer fee goes with what is on no invoice,
  or with the largest part
- A payment matched to an invoice for a client now counts as received from them, even if
  nobody tagged it to them
- **No figure changes when you upgrade.** If a payment you had already matched counts somewhere
  other than its invoice, Sika lists it on the VAT page and on the project's and client's
  pages. Choose whether to count that part with its invoice or leave it as it is. If you
  allowed for it another way, such as in the project's price, leave it
- Workspace exports are now version 12, with where each part counts

### Small changes

- In Chrome on a phone, tapping above a tall window, such as **Add transaction**, now closes
  it, as clicking outside already did on a computer. Anything typed in it is lost
- Screen readers can now read messages that appear over an open window
- After you save in a window that stays open, the Tab key carries on from the button you used
- Library updates

## [1.3.0] - 2026-12-25

Sika 1.3.0 counts UK VAT from the date on your invoices, adds VAT to costs you bill to
clients, lets a credit note lower what a client owes, and takes the VAT you owe off your
net worth.

> ### ⚠️ Read before upgrading from 1.2.0
>
> Back up the database first (see `docs/BACKUP_AND_RESTORE.md`). Migrations run on
> startup. No amount or date you have recorded changes. Coming from 1.1.0 or 1.0.0, read
> the warnings for those versions below as well.
>
> **1. Net worth changes in a workspace with VAT on.** It goes down by the VAT you owe
> HMRC, or up by a refund due. It is the only figure that moves by itself. Workspaces
> with VAT off keep the same figure.
>
> **2. If you also recorded your VAT bill as a debt or a liability account, take it out.**
> Net worth now takes that VAT off twice.
>
> **3. Say how you account for VAT.** The VAT page asks. Until you answer, it counts VAT
> when money moves, as before, which can show less than you owe.
>
> **4. Anything that reads Sika's files.** Workspace exports are now version 11.

### Credit notes and what clients owe

- **A credit note you send can now lower what the client owes,** on their page, in the
  Clients list, on the Overview, and on the PDF statement. The statement shows it as its
  own line, with its number and date
- You say whether the credit note is for costs you bill the client: yes, no, or part of
  it. A client's total holds only those costs, so a credit for anything else, such as a
  project's price, leaves it alone. **No figure changes when you upgrade.** Credit notes you
  already recorded lower nothing until you open them and say
- Money paid back for a credit note does not lower the total as well. A credit note
  refunded in full leaves the total as it was, and one refunded in part lowers it by the
  rest. The statement shows each refund too
- If the client had already paid, Sika shows what you owe them instead of a negative
  amount due
- An invoice you sent can be linked to a client without a project, when you record it or
  later. On a project, the project's client is used. Sika never links one by itself, and a
  credit note on an invoice with no client says that nobody's total will change
- Deleting a client keeps their invoices and removes the link. Deleting a project keeps
  its invoices with its client. If an invoice moves to another client, its credit notes ask
  again what they are for
- The VAT page, Reports, and every figure based on payments stay the same
- Workspace exports are now version 11, with how much of each credit note is for billed
  costs

### VAT on costs billed to clients

- **While VAT is on, each cost you bill to a client says how VAT works on their bill:**
  plus VAT, no VAT, or, for a fixed price, including VAT. HMRC wants VAT added to your own
  costs that you charge on, such as travel, even when you paid none. Something that was
  the client's to pay for is passed on at exactly what it cost, with no VAT. **No figure
  changes when you upgrade.** Costs you already bill say **Not chosen yet**, and the
  client owes what they did before
- At cost, plus VAT is what you paid, less the VAT you reclaim, plus VAT. New costs start
  as plus VAT at 20%
- A new choice on an outgoing applies to payments from then on. Tick the box to use it
  for months already paid too
- **What a client owes now includes the VAT you add.** Once one of their costs has a
  choice, their margin leaves VAT out, because that part is HMRC's
- The PDF statement shows the VAT in each charge. While VAT is on, every statement says
  it is not a VAT invoice
- The client page says which payments to check first: no VAT choice, VAT nobody has
  checked, or VAT marked to reclaim on a cost passed on with none
- The choice never adds to the VAT page, which still counts your invoices and payments
- VAT cannot be turned off while a client's bill adds it
- Workspace exports are now version 10, with the VAT choice on each cost

### VAT by invoice date

- **The VAT page can now count VAT from the date on each invoice, paid or not,** which is
  what HMRC expects unless you use its Cash Accounting Scheme. The page asks the owner how
  you account for VAT. **No figure changes when you upgrade or when you answer.** Until
  you answer, and for the Cash Accounting Scheme, Sika counts VAT when money moves, as
  before
- Record the invoices you send and receive, on the VAT page or on a project: number,
  date, total, VAT, and who it is with. An invoice does not have to be on a project. You
  still make and send invoices wherever you do now
- Match each invoice to its payments, so the VAT counts once and on the right day. One
  payment can cover several invoices, and one invoice can be paid in parts. **Money in**
  and **Add cost** on a project ask which invoice a payment is for
- Sika fills in how much of a payment goes towards an invoice, and you can change it. This
  matters when a client pays part of two invoices before one of them is dated, because the
  split decides which VAT quarter their VAT falls in
- Record a credit note against an invoice you sent or received, and match it to the refund
  if money goes back. Its VAT comes off on the day of the refund, or on the credit note's
  own date if no money moves. Credit notes can never take off more than the invoice
- A refund you match to a credit note is never billed to the client you tagged it to
- A supplier's invoice still unpaid after 6 months says that you may have to pay back the
  VAT you reclaimed. This changes no figure, so ask your accountant
- **An invoice and its payment count twice until you match them.** Sika warns you when
  they look alike, and every form shows what saving does to your VAT
- **Record any invoice that was unpaid on the day VAT starts counting.** Its VAT is
  already in your opening amount, and would count again when it is paid
- An invoice is never income or spending. Reports, budgets, safe to spend, tithing, net
  worth, and project profit still follow payments. Matching a payment that nobody had
  checked fills in its VAT, which then changes those figures as if you had checked it
- The VAT page is split into VAT quarters, with what counts in each and when the return
  is normally due. Sika works out which months they end in from your start date, and VAT
  settings lets you change it. It is still a guide, not a VAT return
- A payment on an invoice or a credit note cannot be made smaller than its match, changed
  to giving or a transfer, or marked as an HMRC payment until you take it off
- In Reports, the safe to spend row for a VAT refund is now called **VAT still to come
  back to you**, because a client can owe it as well as HMRC
- One payment can only be on a project or count towards a client's costs, not both. If you
  split one between a project's invoice and an invoice for costs you billed, all of it
  counts on the project, and the client still shows as owing you for those costs. The form
  says so. Record the two parts as separate payments instead
- Workspace exports are now version 9, with invoices, their payments, and both settings

### VAT in net worth

- **With VAT on, net worth now takes off the VAT you owe HMRC,** so it is usually lower
  than before. A refund due is added instead. The new row on Overview opens the VAT page.
  Workspaces with VAT off keep the same figure
- The row is worked out from payments, not invoices, and counts only payments your
  account balances already include. It leaves out pending payments and most payments with
  no account, and says how many, so it can differ from the VAT page. Put those payments
  in an account to count them
- **If you already recorded your VAT bill as a debt or a liability account, take it out.**
  Net worth would otherwise count it twice

## [1.2.0] - 2026-12-24

Sika 1.2.0 works out the profit on client projects, keeps track of UK VAT, records
payments in other currencies, and stops money moved between your own accounts from
counting as income and spending.

> ### ⚠️ Read before upgrading from 1.1.0
>
> Back up the database first (see `docs/BACKUP_AND_RESTORE.md`). Migrations run on
> startup. **No amount or date you have recorded changes, and no figure moves until
> you use something new.** Coming from 1.0.0, read the 1.1.0 warnings below as well.
>
> These are worth checking, because 1.1.0 could record them wrongly and Sika cannot
> always tell which records are affected:
>
> **1. Dates from QIF files.** They were read month first, so 7 December could be
> saved as 12 July. Import the same file again and Sika offers to correct them.
>
> **2. Imported amounts.** Files in another currency, amounts with decimal commas, and
> amounts written `12.50-` or `12.50 DR` could be recorded wrongly. Compare them with
> the original files.
>
> **3. Workspaces whose currency was changed.** Some accounts or giving reserves may
> still carry the old currency, and Sika refuses transfers and imports for them until
> it is put right. **Settings → Currency** tells you, and corrects it.
>
> **4. Transfers imported as spending and income,** such as a Wise or Revolut top-up.
> Open the transaction and choose **Change to a transfer**.
>
> **5. Anything that reads Sika's files.** Transaction statements in CSV have new
> columns after the existing ones, and workspace exports are now version 8.

### Projects for client work

- The new **Projects** page in business workspaces shows what you will make on a job
  with a price. Enter what you are selling, the supplier price, and your price, then
  add samples, shipping, partners, and any other cost
- Each project shows the profit to expect, what the client still has to pay, what you
  still have to pay, and how each cost compares with the plan. It also shows profit per
  unit, how many units cover your costs, and the lowest price that does
- Add a cost you have paid, pick a payment that is already in Transactions, or add one
  you expect later. The form shows what it does to your profit before you save, and
  offers a payment of the same amount from the same week so it is not entered twice
- A supplier price can be in another currency. What is left to pay is worked out in
  that currency, so a poor rate on the deposit shows up straight away
- A partner can have a fixed amount, a share of the profit, or both. A share is taken
  after every other cost, and is due once the project is finished and the client has
  paid in full. There is no share of a loss
- With VAT on, each price is **plus VAT**, **including VAT**, or **no VAT**. Profit
  leaves VAT out, and what is still to pay includes it. The VAT page shows the VAT
  your projects still have to receive and pay
- A payment on a project is still one transaction, so Reports and budgets do not
  change when you add it. The transaction form has a **Project** field. The client
  comes from the project, and project money stays out of the client's totals and PDF
  statement. The client page lists their projects separately
- A cost with payments on it cannot be removed until they are moved, and VAT cannot be
  turned off while a project price uses it
- A payment on a project cannot be changed to a transfer until it is taken off the
  project. A transfer cannot be deleted while its fee is on one. Matching a
  file row to a payment already on a project keeps it there
- Workspace exports include projects

### Importing transfers

- **Money moved between your own accounts no longer has to count as income and
  spending.** When you check a file, each row can be marked as a transfer to or from
  another of your accounts. If the other side is already in Sika, it asks whether
  they are the same transfer and records it once, whichever file you import first
- Sika also asks when a row looks like a payment you typed in: same amount, same
  direction, within five days, and either in the same account or with no account yet.
  Saying yes keeps your entry, with its category, VAT, project, and client. If it had no
  account, it is put in the one you are importing into. Nothing is matched until you say
  so, and the import waits until every question is answered
- **Change to a transfer** on a transaction puts right a top-up that was imported as
  spending and income. Sika says why when a transaction has to stay as it is, for
  example because it has VAT recorded or belongs to a client. A balance you have
  reconciled never changes
- **Dates in QIF files were always read month first.** Sika now works out the order from the file, and when either reading is
  possible it shows you how the dates will be read and lets you switch. Importing the
  same QIF file again offers to correct dates that were saved the wrong way round
- CSV files can use dates such as 07/12/2026 as well as 2026-12-07
- CSV columns for the original currency, original amount, and fee can be matched. Say
  whether the fee is already in the amount or charged on top. When a row with a fee is
  a transfer, the other account gets what arrived and the fee is kept as spending.
  Deleting that transfer removes its fee
- Sika recognises Wise balance statements and Revolut statements and matches their
  columns for you to check. These layouts come from published descriptions and have
  not been tried on real files yet, so look over the first import. Revolut payments that were reverted or are still pending
  are left out. Wise's transaction history does not show what each payment did to your
  balance, so Sika asks for the balance statement instead
- The review lists every row in the file, not only the first six

### VAT for business workspaces

- For a UK business on the standard VAT scheme. The owner of a business workspace
  kept in pounds can turn VAT on in **Settings → VAT**, with the date to count from
  and what was owed to HMRC on that day. It is off until you turn it on, and nothing
  changes in workspaces that leave it off
- Record the VAT inside a payment: none, 20%, all of it, or an amount you enter. A
  payment nobody has looked at yet says **VAT not checked**, which is different from
  **No VAT**
- The new **VAT** page shows roughly what to set aside, how it is worked out, and
  which payments still need checking. It is a guide, not a VAT return
- **The VAT page can show less than you owe.** Unless you use HMRC's Cash Accounting
  Scheme, you normally owe VAT from when you invoice, and Sika counts it only when the
  money moves. Work out your return from your invoices
- Payments to and from HMRC have their own mark, so paying your VAT bill lowers what
  you owe. You can add one on the VAT page, or mark one that is already in
  Transactions
- **Reports, budgets, projected income, safe to spend, and tithing leave VAT out.** A
  £5,760.00 deposit with £960.00 of VAT counts as £4,800.00 of income and sets aside
  £480.00 of tithe at 10%. Payments to and from HMRC count as neither income nor
  spending, and a payment you have not checked counts in full. The share of income you
  give is worked out the same way
- **Your budgets keep the amounts you set.** In a workspace with VAT on, spending
  against them will look lower than before, and so will income received against a
  projection. Change the amount of any budget that allowed for VAT
- Safe to spend also takes off a VAT refund HMRC still owes you, because you cannot
  spend it until it arrives
- Payments from before the day VAT starts count in full until you add their VAT in
  Transactions. Until then, safe to spend can be too high by up to the amount you owed
  HMRC on that day
- Changing the VAT or the HMRC mark on income corrects what it set aside for giving.
  Gifts you have recorded do not change, so if you gave more than the corrected amount, the
  difference counts towards your next one
- Account balances, days of runway, imports, statements, client totals, and what is
  still to pay keep the full amount
- VAT cannot be turned off once a payment has VAT recorded, because past figures
  would change without warning. The Flat Rate Scheme is not covered yet
- Transaction statements for a workspace with VAT on have VAT columns, and workspace
  exports include VAT

### Payments in other currencies

- Record a payment sent or received in another currency. Choose **Paid in another
  currency?** under Amount, then enter what was sent and any fee included in the
  total. Sika works out the rate so you can check it against the receipt
- Your totals, budgets, and reports still use the money that left or arrived in
  your own currency, fee included. They do not move when exchange rates do, and no
  existing figure changes when you upgrade
- If you only know the rate, Sika fills in the total and keeps the payment pending
  until you enter and confirm the real one
- Transactions show the original amount beneath your own currency. Select it to see
  the rate and fee
- Scanning a receipt in another currency fills in that currency and leaves the total
  that left your account for you to enter
- Transaction statements have new columns for the original currency, original amount,
  fee, and rate. In CSV files they come after the existing columns. Workspace exports
  include the same details

### Currency safety

- **A workspace's currency is now fixed once it holds money records.** Changing it
  never converted anything: it only relabelled past amounts, and left accounts and
  giving reserves in the old currency. First-time setup still lets you choose
- If the wrong currency was chosen, the workspace owner can use **Settings →
  Currency → Correct the currency label**. No amounts are converted. The workspace,
  its accounts, and its giving reserves change together
- A currency that payments here were already sent or received in cannot become the
  workspace's own. Change those payments first
- A workspace with VAT turned on has to stay in pounds, so its currency label cannot
  be corrected to another one
- If you changed a workspace's currency in an earlier version, some accounts or
  giving reserves may still carry the old one. Settings → Currency tells you, and
  the same action puts them right. Until then, Sika refuses transfers between
  accounts with different currencies and imports into the ones left behind
- New workspaces can only use a currency from Sika's list. Existing workspaces keep
  the currency they have
- OFX, QFX, CAMT.053, and CSV rows in another currency are refused instead of being
  recorded as if they were in yours. So are debt statements in another currency.
  When a file does not say which currency it uses, the review screen tells you how
  it will be read
- Amounts with more than one possible meaning, such as `-1.234,56`, are refused
  instead of misread. Amounts written `12.50-` or `12.50 DR` are now read as money
  out
- **Worth checking:** if you have imported files in another currency, or with decimal
  commas, those transactions may hold wrong amounts. Sika cannot tell which ones, so
  compare them with the original files

### Fixed

- Amounts in currencies usually written without two decimal places, such as yen and
  dinars, now show the same two decimals everywhere. Some screens hid part of the
  amount
- In long dialogs, such as **Add transaction**, the form showed through beneath the
  Save button
- Messages shown while a dialog is open, such as why an import failed, now appear in
  front of it. They were blurred behind it

## [1.1.0] - 2026-12-24

Sika 1.1.0 installs from a published image without building anything, lets you
share a workspace with other people, and adds accounts, bank imports, recurring
money, giving records, and debt statement import.

> ### ⚠️ Read before upgrading from 1.0.0
>
> Back up the database first (see `docs/BACKUP_AND_RESTORE.md`). Migrations run
> on startup, and existing sign-ins and records carry over. No recorded amount
> changes, but some reports now work figures out differently (see 3).
>
> **1. Check the interest rate on loans you have given.** Rates are now charged
> **monthly**. 1.0.0 stored the number without saying what period it covered, so
> if you typed a yearly rate, edit the loan and enter the monthly one.
>
> **2. Local AI servers need permission.** Receipt scanning no longer calls
> `http://` or private-network addresses such as a local Ollama unless you set
> `SIKA_ALLOW_PRIVATE_AI_ENDPOINTS=true`. `OPENAI_API_KEY` is now only sent to
> OpenAI; other providers that need a key use the one saved in Settings.
>
> **If you ever switched AI provider without entering a new key,** the old
> provider's key may still be saved. Enter the right key in Settings or clear the
> field. If you scanned a receipt after switching, the old key was sent to the new
> provider, so replace it at the provider it belongs to.
>
> **3. Some report figures will look different.**
>
> - *Average monthly spend* was too low and will now read higher. It divided by
>   too many months, including months before your first record.
> - *Days of runway* was wrong, and disappears when you upgrade. It now comes from
>   the balances of your accounts, which 1.0.0 did not have. It returns once you
>   have added your accounts, your transactions are assigned to them, and there is
>   a full month of history. It stays hidden if you have recent payments to a card,
>   an overdraft, or another debt that is not a loan or mortgage. Recent loan and
>   mortgage payments hide it too, unless you turn on *Payments are already in my
>   transactions* for that debt.
> - The last 7 and 30 days now cover exactly 7 and 30 days, so totals for those
>   periods can move slightly.
>
> **4. Receipts attached before this release need attaching again.** Their files
> are not deleted, but Sika cannot prove which workspace owns them. A ZIP export
> fails while a workspace still refers to one. See `docs/RECEIPT_OWNERSHIP.md`.
>
> **5. Logged bill payments become transactions.** Each payment you logged against
> an outgoing now appears in Transactions. Expense totals do not change, because
> 1.0.0 already counted those payments.
>
> **6. Moving to the published image?** Keep the same Compose project name,
> database password, and `BETTER_AUTH_SECRET`, and rename
> `NEXT_PUBLIC_SITE_URL` to `PUBLIC_URL`. See *Updating an existing install* in
> `docs/SETUP.md`.

### Installing and running Sika

- Added `docker-compose.prod.yml`, which runs the published image with a private
  database, and `scripts/bootstrap.sh`, which generates the secrets
- `PUBLIC_URL` is read when the container starts, so one image works on any
  domain. `NEXT_PUBLIC_SITE_URL` still works as a fallback
- Added commands to create, validate, and restore database backups. They accept
  1.0.0 backups and upgrade them while restoring
- The home page is now the sign-in page

### Passwords

- Change your password in **Settings → Password**. Your other devices are signed out
- If the server has email set up, **Forgot your password?** on the sign-in page
  sends a link that works once and expires after an hour
- Without email, the person hosting Sika can reset a password with one command. See
  *Reset a forgotten password* in `docs/SETUP.md`

### Receipt scanning

- Scanning works without S3 storage. Sika fills in the details for you to review
  and tells you the image was not kept
- A failed image upload no longer loses the scanned details
- AI providers that need no key, such as a local Ollama, work without a
  placeholder, and a saved key can be removed in Settings

### Sharing a workspace

- Owners can invite people to a workspace as editors or viewers with an expiring,
  single-use link, then change their role or remove them. Registration stays
  closed to anyone without an invitation
- Transactions can be assigned to a member for review, with a history of who
  reviewed what
- Reminders and read state are kept separately for each member
- Each new workspace gets its own default categories and first-time setup

### Budgets, goals and allocations

- Budgets can be copied into the next period, optionally carrying over what is left
- Added optional monthly envelope budgeting
- Goals can have a target date with the monthly amount needed, and a history of
  money added and spent
- Added stewardship allocations on the Giving page: rules that set aside a tithe
  and other shares of income, with reserves that giving draws down

### Reports and exports

- Reports can compare against the same period last year
- Added weekly, monthly, and quarterly transaction statements as CSV or a
  printable page
- Added JSON and ZIP exports of a whole workspace
- Added a PDF statement for each client or person

### Debts and recurring payments

- Debt statements can be imported from a text-based PDF, CSV, or text file and
  checked before saving, including Barclaycard Commercial statements
- Payments printed on a statement can be recorded with it, without counting a
  payment twice when you later enter it by hand
- A debt can be linked to a liability account so net worth counts it once
- If your payments to a card or loan, or the purchases they pay for, are already
  in your transactions, edit the debt and turn on **Payments are already in my
  transactions**. Sika then leaves that debt's payments out of your spending,
  including past ones. It is off until you turn it on
- Recurring payments can have start and end dates, and amount changes that take
  effect from a chosen date
- Logging a recurring payment now uses its due date rather than today
- Loans given are grouped into active, repaid, and written off

### Everyday use

- Adding a transaction is now one short form, with a button on every page on phones
- Every page can be reached from the phone navigation, and the ledger, settings,
  calendar, and investments fit tablets

### Fixed

- Reports showed the default workspace's figures when another was active
- Transaction dates could appear a day early west of UTC
- Clearing a transaction's note did not save
- Long dialogs could not be scrolled on short screens
- The overview showed £0.00 when figures failed to load
- Money recovered from a client was under-counted for directly tagged expenses
- "Budgets this month" and "Projected income this month" included budgets whose
  dates had passed. Budget cards now open the transactions for the budget's own dates
- The spending trend and monthly projections counted months with no records. They
  now use full calendar months, and say when there is not enough history
- Transactions could repeat or go missing between pages

### Security

- Every record is now checked against its workspace, so a member of one workspace
  cannot read or change another's records or files
- Users can no longer redirect the operator's AI key to another address, and
  saved AI keys are encrypted with `BETTER_AUTH_SECRET`
- Changing the AI provider or its address now removes the saved key instead of
  sending it to the new address
- Reconciled money can no longer be changed by a second edit at the same moment
- Updated Node.js, Next.js, Better Auth, and other dependencies to patched releases

### Loan interest

- Loans given now carry a **monthly** interest rate and report what it has
  actually cost the borrower. The rate field was previously stored and displayed
  as a bare percentage with no period and no arithmetic behind it
- Interest is simple, never compounded, and accrues on the declining principal,
  so a part-payment reduces every later month's charge. Months are whole,
  ticking on the loan date's day-of-month, so the figure is one a borrower can
  verify in their head
- A loan detail page at `/dashboard/loans/[id]` shows the month-by-month
  schedule alongside four figures: interest assumed when the term was agreed,
  interest accrued to date, what it takes to settle today, and a frozen total
  once the loan is cleared. A settlement-date control answers "what if they pay
  in March instead" without recording anything
- Repayments settle principal first, and cash received above principal now
  counts as interest paid instead of being silently discarded
- `fully_repaid` now means principal *and* interest are settled, and the status
  is rederived from the repayment ledger on every mutation, including edits to
  the rate, principal, or dates
- Writing a loan off freezes interest at that date, so an unpaid balance stops
  growing towards a figure nobody would put in front of a borrower
- Outstanding interest is reported separately from outstanding principal and is
  deliberately excluded from net worth: unpaid interest on an informal loan is
  not an asset. `loans_given.outstanding_balance` remains principal only
- Fixed a lost-update bug where two repayments recorded close together each
  computed the balance from a snapshot read outside the transaction, so one
  silently overwrote the other
- `outstanding_balance` is no longer settable through the API; it is derived
  from the repayment ledger

### Projected income

- Added a workspace-scoped projected income section, the income counterpart to
  category budgets, so personal and business workspaces can each plan what they
  expect to receive in a month, quarter, or year
- The overview now shows this month's expected versus recorded income by
  category, without treating extra receipts as over-budget
- Envelope budgeting still uses these income amounts as the expected total to
  assign across expense and giving envelopes

### Recurring money foundation

- Extended recurring records to cover income, expenses, and giving through one
  workspace-scoped service and API contract while preserving existing bills as expenses
- Recurring giving can reference an existing recipient and designation; client
  attribution, recovery terms, and outgoing payment logs remain expense-only
- Added idempotent monthly expectation drafts that snapshot due dates and amounts
  without entering planned money into the ledger
- Transaction imports now match recurring drafts within a seven-day window when
  the payee agrees or the candidate is otherwise unambiguous, carrying the
  recurring category and attribution onto the cleared transaction
- Monthly expectations can be adjusted without changing their recurring template,
  and multiple ledger transactions can partially settle one expectation with
  outstanding and overpaid amounts reported separately
- Added a workspace financial calendar that combines recurring income, expenses,
  giving, and debt payment dates, distinguishing statement amounts from estimates
  and showing partial or completed settlement without changing ledger totals
- Added a workspace-scoped notification inbox for income and payments due within
  seven days, with live outstanding amounts, unread badges, and durable read state
- Added optional workspace-scoped Web Push and SMTP delivery for unread due-money
  reminders, with a token-protected dispatcher and per-occurrence deduplication
- Imported transactions needing classification now appear as live notifications
  and disappear automatically when marked reviewed
- Active budgets now notify at 80% usage and again when exceeded, across the
  in-app inbox, Web Push, and SMTP
- Added opt-in backup monitoring with a token-protected success-report endpoint
  and durable last-success status in Settings
- Configured backup monitoring now alerts after 48 hours without a validated
  success, through the in-app inbox, Web Push, and SMTP
- Added integrity checks for incompatible attribution and safe type changes.

### Giving recipients and funds

- Added workspace-scoped giving recipients and recipient-specific funds or
  designations, with archive controls that preserve historical gift records
- Giving transactions can now carry recipient and designation attribution
  separately from their broad category; client attribution remains unavailable
  for giving because recipients are a distinct relationship
- Added one-time, monthly, quarterly, and yearly giving commitments with custom
  reporting periods that compare scheduled expectations against exactly
  attributed giving transactions without generating ledger entries
- Added an optional giving-to-income context for the selected giving period,
  showing recorded income, all giving, and their percentage without assuming a target
- Giving transactions can now hold multiple optional PDF or image supporting documents;
  existing giving receipt attachments are preserved during migration
- Added a date-filtered giving review that identifies gifts without supporting documents
- Added annual personal giving summaries by recipient and designation with CSV export

### Reusable imports and payees

- Transactions now store payees and merchants separately from categories and
  notes, including manual entry, receipt scanning, search, and CSV import
- CSV mappings can now be saved per financial account and reused or updated on
  later imports
- Bank statements can now be imported directly from OFX/QFX, QIF, and CAMT.053
  files through the same duplicate review and reconciliation safeguards as CSV
- Imported transactions now enter a dedicated review inbox, where selected
  rows can be classified, assigned a payee, and marked reviewed in bulk
- Transaction rules can now classify future imports by payee or note text,
  applying a category, tags, client attribution, or reviewed state without
  changing ledger amounts, dates, types, accounts, or reconciliation status

### Bank-friendly transaction imports

- CSV imports now accept either signed amounts or separate debit and credit
  columns, infer income and expense direction, and default missing categories to
  `Uncategorized`
- Added bank-reference mapping and stable, account-scoped import fingerprints
- Imports now have an explicit duplicate-check step and skip both repeated rows
  in one file and transactions imported previously

### Financial accounts and reconciliation

- Added workspace-scoped asset and liability accounts with opening balances,
  cleared balances, and projected balances that include pending transactions
- Transactions can be assigned to an account and marked pending, cleared, or
  reconciled; existing transactions remain unassigned rather than being guessed
  into a fabricated account
- Added linked transfers. They update both account balances but never enter
  income, expense, giving, budget, or report totals
- Added statement reconciliation. A reconciliation succeeds only when the
  cleared ledger agrees with the statement, then locks the reconciled money from
  edits and deletion
- Added an Accounts page, transaction account/status filters, import targeting,
  and account balances in the net-worth rollup

See `docs/PRODUCT_ROADMAP.md` for the dependency-ordered programme this begins.

### Clients, and the costs you carry for them

- **New Clients page** at `/dashboard/clients` — everyone you front costs for,
  what those costs come to each month, what has come back, and what has not.
  Labelled **People** in a personal workspace, where the same shape covers a
  cost you cover for someone who reimburses you
- **A recurring outgoing can name who it is really for.** Alongside the vendor it
  is paid to, each outgoing carries one of four terms: *own cost* (nobody else
  pays), *at cost*, *fixed price* (you charge your own figure), or *in retainer*
  (already covered, so no separate recovery is expected). The outgoings page now
  splits its monthly commitment into what you carry yourself and what you carry
  for someone
- **Transactions can be attributed to a client**, which is how money coming back
  is matched against money fronted
- **Recovery accrues when a cost is actually paid, not when it falls due** — a
  domain renewing in November is not owed to you in August. An at-cost line
  recovers what was really paid, so a bill that went up recovers the real figure
- **Nothing is netted in the ledger.** A recovered cost is still an expense and
  its recovery is still income; totals, budgets and CSV export see both sides in
  full. Netting happens only in the client view and in the overhead split. This
  is the same discipline as the debt-interest rule
- Amounts owed to you use the obligation token, as loans given already do, and
  every rebill mode states its terms in words rather than by colour

### Debts: per-APR interest buckets

- A statement's interest can now be recorded as multiple APR lines — a 0%
  balance transfer next to purchases at the standard rate, cash advances, and
  so on — exactly as the issuer prints them. Each line shows the rate it
  implies against its own APR, while the statement keeps a single blended rate.
  The plain three-number close flow is unchanged when only one rate applies

## [1.0.0] - 2026-08-11 - Open Source Release

Sika is now open source under the MIT license, renamed from SurplusWise, and
settled on a single-account-per-instance model. Version 1.0.0 marks that the
license, the name, the security posture and the visual direction are all
commitments rather than works in progress.

> ### ⚠️ Read before upgrading
>
> **1. Set `SIKA_SETUP_TOKEN`.** Registration is now closed by default. An empty
> instance is claimed once by whoever knows this server-side token; after that
> account exists, signup is refused at the auth API, not just hidden in the UI.
> A deployment without the variable set cannot create its first account.
>
> **2. Reconcile down to one account first.** The migration that enables the lock
> aborts if the `users` table holds more than one row, and the application
> container waits on migrations completing successfully — so on a multi-account
> instance the upgrade stops and the app does not start. Back up, reduce to the
> single account you intend to keep, then upgrade.
>
> **3. Database rename** — see the note under *Renamed* below.

### Debts: statements, interest, and the cost of borrowing 💳

- **Billing cycles are now records.** A new statement holds the period, opening
  and closing balance, interest and fees charged, the minimum payment, and
  optionally the balance the issuer charged interest against
- **The rate each cycle implies** is derived and shown against the APR on file,
  which is what surfaces an expired promotional rate or a differently-priced
  cash advance
  - Exact when the statement prints the balance subject to interest; otherwise
    estimated from the opening/closing midpoint and labelled **est.**, because
    issuers charge on an average daily balance rather than the closing figure
  - Annualised by compounding over the actual period length, so it is an EAR
    comparable to an advertised APR rather than a nominal ×12 figure
- **Interest is never counted as an expense.** The debt payment already is, and
  the interest sits inside it. It is reported separately as *cost of borrowing*
  — on the debt page, in analytics, and as its own row type in the CSV export
- **Minimum payments** prefer the statement's own figure, then the one you
  recorded, then a forecast in the shape FCA CONC 6.7.5R requires of UK issuers.
  The forecast applies only to credit cards and overdrafts; amortising debts are
  set by their agreement, not by a percentage of the balance
- **Payments settle a statement.** Money paid after a cycle closes counts towards
  what is owed, and a debt leaves the due-date panels once covered
- **New debt detail page** at `/dashboard/debts/[id]` — statement table, payments,
  balance snapshots, and a cost-of-borrowing summary. Closing a cycle prefills
  from the previous statement and asks for three numbers
- **Debts now appear in *Needs your attention* and *Coming up***, using the
  latest statement's due date and minimum. A card minimum was previously
  invisible in both while a small subscription was not
- Payments moved out of balance logs into their own table; balance logs are now
  purely point-in-time snapshots

### Registration: one account per instance 🔐

- Public self-registration is closed. The first account is claimed with the
  operator's `SIKA_SETUP_TOKEN`; afterwards signup is refused at the auth API
- A unique index enforces the single account at the database level
- There is no admin tier — the first account is an ordinary user, and the setup
  token is bootstrap authority rather than a product role

### Redesign: The Quiet Ledger 🎨

- Dark canvas is now the default theme, with light as a derived counterpart
- The eight-item top bar becomes a grouped left sidebar (*Money in & out* /
  *Balance sheet*), with a five-slot tab bar on small screens
- The dashboard becomes five bands, leading with net position and pairing
  *Needs your attention* against *Coming up*
- Transactions, debts, investments and outgoings are rebuilt as tables so the
  figures that matter line up down the page
- Money colours are semantic tokens — income, expense, giving and obligations —
  rather than raw palette values
- Typography moves to Bricolage Grotesque for figures and headings with Geist for
  everything else, both self-hosted
- Sika brand identity: new logo, icon set, and PWA icons

### Renamed 🏷️

- **SurplusWise is now Sika** (Twi for "money")
  - Application UI, metadata, PWA manifest, and documentation updated
  - npm package name is now `sika`
  - Default Postgres role and database renamed to `sika`
  - Default S3 bucket example renamed to `sika-receipts`

> **Upgrading an existing deployment:** the database name only changes if you use
> the bundled `docker-compose.yml` or `.agents/setup` defaults. Deployments that
> set `DATABASE_URL` explicitly (including Dokploy) are unaffected. If you rely on
> the defaults, either rename your database or keep pointing `DATABASE_URL` at the
> existing `surpluswise` database.

### Added

- **Installable PWA** with a service worker that caches only static assets —
  icons, manifest, favicon — and never authenticated pages or financial data
- MIT `LICENSE` file — the project previously claimed MIT in the README without
  granting it, which left it all-rights-reserved
- `CONTRIBUTING.md`, `SECURITY.md`, and `CODE_OF_CONDUCT.md`
- GitHub issue forms, pull request template, and Dependabot configuration
- CI workflow running lint, typecheck, build, dependency audit, and a Docker build
- Release workflow publishing multi-arch images to GHCR on version tags
- `.nvmrc` pinning the Node version used by CI and the Dockerfile

### Changed

- README restructured for self-hosters, with a Docker Compose quick start and an
  explicit note that receipt scanning and S3 storage are optional
- Dashboard footer now links to the MIT license instead of reserving all rights

### Fixed

- **Accessibility**
  - Nineteen selects, one switch and fourteen icon-only buttons reached screen
    readers with no accessible name; all now carry explicit labels. Radix renders
    these as `<button>`, which a `<label for>` does not name
  - Pinch zoom restored
  - Budget progress exposed to assistive technology
  - The giving token no longer stands in for "positive" or "success" — gains,
    settled statuses and under-budget states use neutral or semantic colours
- Authentication now works behind supervised portal origins
- The Tailwind v4 styling layer, which was silently loading no configuration

### Internal

- The test suite runs on every pull request
- `PRODUCT.md` and `DESIGN.md` document the product and visual direction
- Coding agents no longer write generated files into the repository root

### Configurable AI Provider 🤖

#### Added
- **AI Provider Settings**
  - Configure any OpenAI-compatible API provider (OpenAI, OpenRouter, Groq, Together AI, Ollama, Custom)
  - Per-user settings stored in database with encrypted API keys
  - Model selector with predefined options for each provider
  - Enable/disable toggle for AI features
  - Settings UI in dashboard settings page

- **Supported Providers**
  - **OpenAI** - Official API with GPT-4o models
  - **OpenRouter** - Access 100+ models including free tiers (Gemma, Llama, etc.)
  - **Groq** - Ultra-fast inference at competitive prices
  - **Together AI** - Open-source models with great pricing
  - **Ollama** - Run models locally on your machine
  - **Custom** - Any OpenAI-compatible API endpoint

- **Database Schema**
  - New `ai_provider_settings` table with user-scoped configuration
  - Encrypted API key storage
  - Unique index per user for one configuration per user

- **API Routes**
  - `GET /api/ai-provider` - Retrieve current settings and provider defaults
  - `PUT /api/ai-provider` - Update provider configuration

- **Receipt Scanning Integration**
  - Updated `/api/receipts/scan` to use configured provider
  - Specific error messages for missing configuration
  - OpenRouter-specific headers for proper tracking

### Smart Spending Insights & Predictions 📊

#### Added
- **Spending Prediction Engine**
  - Projects monthly income and expenses based on current period + 3-month historical averages
  - Trend direction detection (improving/stable/declining) with contextual insights
  - Days of runway calculation for negative cash flow scenarios
  - 70/30 weighted blend of current period vs historical data for accurate projections

- **Safe-to-Spend Breakdown**
  - Detailed breakdown showing available funds, committed expenses, and goal allocations
  - Committed expenses include recurring outgoings + minimum debt payments
  - Active goals allocation sums remaining amounts across all active savings goals
  - Final "remaining" amount after accounting for commitments

- **Backend Analytics Service (`lib/db/analytics.ts`)**
  - `getHistoricalMonthlyAverages()` - Calculates rolling 3-month averages
  - `calculateSpendingPrediction()` - Projects cash flow and determines trends
  - `getActiveGoalsAllocation()` - Aggregates remaining goal amounts
  - `getCommittedMonthlyExpenses()` - Totals recurring obligations

- **UI Components (`components/dashboard/analytics-charts.tsx`)**
  - New "Spending Prediction" card with projected income/expenses, trend direction, and runway
  - New "Safe to Spend Breakdown" card showing the full financial picture
  - Visual indicators for trend direction (improving/declining/stable)

#### API Changes
- `/api/analytics` now returns `spendingPrediction` and `safeToSpendBreakdown` fields

#### Technical Details
- Type-safe interfaces: `SpendingPrediction` and `SafeToSpendBreakdown`
- All calculations happen server-side for consistency
- Fully backward compatible - existing consumers unaffected

---

## [0.10.0] - 2026-02-25

> **Never tagged.** This entry documents work that shipped on the main branch but
> was not released; `v0.9.2` was the last tag before `v1.0.0`. There is no
> `v0.10.0` to check out.

### Finance Workspaces 🏢

#### Added
- **Workspace System**
  - Switch between Personal and Business finance workspaces
  - All existing features available in both workspaces with fully isolated data
  - Create additional workspaces with Personal or Business type
  - Workspace switcher dropdown in the dashboard navigation bar
  - Default "Personal" workspace auto-created for every user

- **Database Changes**
  - New `workspaces` table with `personal`/`business` type enum
  - `workspace_id` column added to all domain tables (transactions, categories, budgets, recurring_outgoings, debts_credits, loans_given, investments)
  - Migration automatically backfills existing data into a default "Personal" workspace
  - Workspace-scoped indexes for query performance

- **Backend Architecture**
  - `requireAuthWithWorkspace()` server helper resolves workspace from `x-workspace-id` header
  - Falls back to user's default workspace when header is not set
  - All service functions and API routes now workspace-aware
  - New `/api/workspaces` CRUD endpoints

- **Frontend Architecture**
  - `WorkspaceProvider` React context wrapping the dashboard
  - Active workspace persisted in localStorage
  - `apiFetch` automatically includes workspace header on every API call
  - All `useApiQuery` hooks auto-refresh when workspace changes
  - Custom `workspace-changed` event for cross-component coordination

#### Technical Details
- 32 files changed across schema, services, API routes, and UI
- Zero breaking changes — existing data seamlessly migrated
- Workspace selection is transparent to existing components

## [0.8.1] - 2026-02-02

### Changed
- Version bump to 0.8.1

## [0.6.1] - 2026-01-22

### Quick Wins & Enhancements ✨

#### Added
- **SEO & Social Media**
  - Comprehensive meta tags with OpenGraph and Twitter Card support
  - Keywords optimization for better search visibility
  - Social media preview images configuration
  - Structured metadata with templates
  - Search engine verification support ready
  - App icons for all platforms (192x192, 512x512, Apple touch icon)

- **User Experience**
  - Custom 404 page with helpful navigation
  - Keyboard shortcuts system for navigation and actions
    - `Ctrl + D` - Go to Dashboard
    - `Ctrl + T` - Go to Transactions
    - `Ctrl + R` - Go to Reports
    - `Ctrl + ,` - Go to Settings
    - `?` - Show keyboard shortcuts help
  - Keyboard shortcuts help dialog (`?` key)
  - Version number display in footer (v0.6.1)

- **Accessibility**
  - Focus trap hook for modal dialogs
  - Focus return hook for better keyboard navigation
  - Improved focus management across the app
  - Better keyboard navigation support

- **Developer Experience**
  - Toast helper utilities for common patterns
  - Undo toast functionality for reversible actions
  - Success and error toast helpers
  - Sitemap.xml generation for SEO
  - Robots.txt configuration

#### Enhanced
- Layout metadata now includes comprehensive SEO properties
- Footer displays version information
- Better structured data for search engines

#### Technical Details
- Added `use-keyboard-shortcuts` hook
- Added `use-focus-trap` hook for accessibility
- Added `toast-helpers` utilities
- Dynamic sitemap generation
- Robots.txt configuration with proper disallow rules

## [0.6.0] - 2025-01-21

### Backend Migration - Supabase to Convex + Better Auth ✅

#### Changed
- **Database**: Migrated from Supabase (PostgreSQL) to Convex (real-time document database)
- **Authentication**: Replaced Supabase Auth with Better Auth using `@convex-dev/better-auth`
- **Schema**: Converted SQL schema to Convex schema with optimized indexes

#### Added
- **Convex Functions**
  - `convex/transactions.ts` - Transaction queries/mutations with optimized date-range filtering
  - `convex/categories.ts` - Category management functions
  - `convex/budgets.ts` - Budget tracking with efficient spending calculations
  - `convex/receipts.ts` - Receipt storage using Convex file storage
  - `convex/auth.ts` - Better Auth integration with Convex adapter

- **Performance Optimizations**
  - `listRecent` query for dashboard - fetches only 5 most recent transactions using `.order("desc").take(5)`
  - Date-range queries use `by_userId_date` index with `gte`/`lte` at database level
  - Budget spending calculations now query only relevant date ranges per budget

- **Database Indexes**
  - `by_userId` - Base user filtering
  - `by_userId_date` - Optimized date range queries
  - `by_userId_type` - Transaction type filtering
  - `by_userId_category` - Category filtering
  - `by_userId_active` - Active budget queries

#### Preserved
- API routes maintained as shims wrapping Convex for backward compatibility
- Existing component interfaces unchanged
- All features continue to work as before

#### Removed
- `lib/supabase/` directory
- `types/database.ts` (Supabase types)
- `proxy.ts` (Supabase middleware)

#### Technical Details
- Better Auth manages user tables in component namespace (not visible in main Convex tables)
- Real-time updates via Convex subscriptions
- End-to-end TypeScript types from schema to client
- Zero SQL required - document-based queries

## [0.5.0] - 2024-11-05

### Phase 4: Polish & Enhancements - Complete ✅

#### Added
- **PDF Report Generation**
  - Export financial reports as PDF with formatted data
  - Professional PDF layout with headers and footers
  - Automatic pagination for large reports
  - Category breakdowns with percentages in PDF
  - Period-based report generation
  - Branded PDF reports with Sika branding

- **Dark Mode Support**
  - System-aware theme detection
  - Manual theme toggle between light and dark modes
  - Smooth theme transitions without flash
  - Dark mode optimized color scheme
  - Theme toggle button in navigation bar
  - Persistent theme preference across sessions

- **Budget Tracking System**
  - Create budgets for expense and giving categories
  - Monthly, quarterly, and yearly budget periods
  - Real-time budget vs actual spending tracking
  - Budget progress indicators with color coding
  - Budget status alerts (ok, warning, exceeded)
  - Visual progress bars for each budget
  - Edit and delete budget functionality
  - Budget overview widget on dashboard

- **Budget Management Features**
  - Full CRUD operations for budgets
  - Automatic date range calculation by period
  - Spent vs remaining calculations
  - Percentage-based progress tracking
  - Status indicators (green for ok, amber for warning, red for exceeded)
  - Budget-to-actual comparisons
  - Category-specific budget allocation
  - Prevent duplicate budgets for same category/period

#### Enhanced
- Navigation bar now includes theme toggle
- Settings page enhanced with budget management section
- Improved color scheme for dark mode compatibility
- Better accessibility with theme support
- Dashboard includes budget overview widget

#### API Routes
- `/api/budgets` - GET (with period/type filters), POST
- `/api/budgets/[id]` - GET, PUT, DELETE

#### UI Components
- ThemeProvider wrapper for theme management
- ThemeToggle button component
- BudgetManagement component with CRUD interface
- BudgetOverview dashboard widget

#### Technical Details
- next-themes integration for seamless theme management
- jsPDF library for PDF generation
- Optimized budget calculations with transaction aggregation
- Real-time budget status updates
- Production build successful with all features
- Zero TypeScript errors

## [0.4.0] - 2024-11-05

### Phase 3: Analytics & Reports - Complete ✅

#### Added
- **Analytics & Reports Page**
  - Interactive charts and visualizations using Recharts
  - Spending trends chart with line graphs
  - Category breakdown with pie charts
  - Period-based filtering (weekly, monthly, quarterly, yearly, custom)
  - Custom date range selection
  - Real-time analytics data
  - Expense and giving comparison charts
  - CSV export functionality for reports

- **Receipt Scanning with AI**
  - OpenAI Vision API integration for receipt scanning
  - Automatic data extraction from receipt photos
  - Support for JPG and PNG images (up to 5MB)
  - Receipt upload to Supabase Storage
  - Receipt preview and confirmation
  - Auto-populate transaction form from scanned data

- **Category Management**
  - Full CRUD operations for custom categories
  - Create new expense and giving categories
  - Edit category names and colors (custom categories)
  - Delete unused custom categories
  - Color picker for category customization
  - Protection for default categories
  - Prevention of deletion for categories in use

- **API Routes**
  - `/api/analytics` - GET analytics data with period filtering
  - `/api/receipts/scan` - POST receipt image for AI scanning
  - `/api/categories/[id]` - PUT, DELETE for category management

- **UI Components**
  - ReceiptScanner component with image preview
  - AnalyticsCharts component with interactive visualizations
  - CategoryManagement component with CRUD interface
  - Tab interface for manual entry vs receipt scanning
  - Period selector with multiple time ranges

#### Enhanced
- Transaction form now supports receipt scanning mode
- Settings page now includes category management
- Reports page fully functional with real data
- Improved transaction workflow with AI assistance

#### Technical Details
- Lazy-loaded OpenAI client to avoid build-time errors
- Recharts integration for data visualization
- Optimized analytics API with aggregated data
- Base64 image encoding for OpenAI Vision API
- Supabase Storage integration for receipt files
- Production build successful with all features

## [0.3.0] - 2024-11-04

### Phase 2: Core Transaction Management - Complete ✅

#### Added
- **Transaction Management**
  - Complete CRUD operations for transactions (Create, Read, Update, Delete)
  - Transaction form dialog with validation
  - Support for both expense and giving transaction types
  - Real-time transaction list with search and filtering
  - Date, category, and type filters
  - Edit and delete functionality for transactions

- **Category System**
  - Default categories for expenses (10 categories)
  - Default categories for givings (8 categories)
  - Automatic category seeding on first API call
  - Category API routes for future management
  - Color-coded categories

- **Dashboard Enhancements**
  - Real statistics from database
  - Monthly expense and giving totals
  - Net balance calculation (surplus/deficit)
  - Transaction count display
  - Recent transactions preview (last 5)
  - Quick action buttons for adding transactions
  - Dedicated transactions page

- **API Routes**
  - `/api/transactions` - GET (with filters), POST
  - `/api/transactions/[id]` - GET, PUT, DELETE
  - `/api/categories` - GET (with auto-seeding), POST
  - Server-side authentication checks on all routes
  - Comprehensive error handling

- **UI Components**
  - Select dropdown component
  - Dialog modal component
  - Textarea component
  - Transaction form with date picker
  - Transaction list with icons and color coding
  - Filter controls for search and filtering

#### Changed
- Dashboard now shows real data from database instead of placeholders
- Updated navigation to include transactions page
- Modified layout to use system fonts instead of Google Fonts

#### Technical Details
- All API routes use Supabase RLS for security
- Client and server components properly separated
- TypeScript types aligned across components
- Build successful with zero errors
- Production-ready code

## [0.2.0] - 2024-11-04

### Updated to Next.js 16 and React 19 🚀

#### Changed
- **Framework:** Upgraded Next.js from 14.2.18 to 16.0.1
- **Runtime:** Upgraded React from 18.3.1 to 19.0.0
- **Runtime:** Upgraded React DOM from 18.3.1 to 19.0.0
- **Build Tool:** Now using Turbopack by default (Next.js 16 feature)
- **Types:** Updated @types/react and @types/react-dom to v19
- **Linting:** Updated ESLint from v8 to v9
- **Config:** Updated eslint-config-next to 16.0.1

#### Fixed
- Migrated from `middleware.ts` to `proxy.ts` (Next.js 16 convention)
- Updated middleware function export to `proxy` function
- Replaced deprecated `images.domains` with `images.remotePatterns` in next.config.js
- Resolved all deprecation warnings

#### Technical Details
- Build continues to work successfully with React 19
- All peer dependency warnings are expected (Radix UI libraries will update soon)
- Application fully compatible with React 19's new features
- Turbopack provides faster development builds

## [0.1.0] - 2024-11-04

### Phase 1: Foundation Layer - Complete ✅

#### Added
- **Project Setup**
  - Initialized Next.js 14 with TypeScript and App Router
  - Configured Tailwind CSS for styling
  - Integrated shadcn/ui component library
  - Set up ESLint for code quality

- **Authentication System**
  - Supabase authentication integration with `@supabase/ssr`
  - User signup page with email/password validation
  - User login page with form validation
  - Logout functionality
  - Protected routes with middleware
  - Auth callback handler for email verification
  - Session management across server and client

- **UI Components**
  - Button component with multiple variants
  - Card components for content display
  - Input and Label components for forms
  - Toast notification system
  - Toaster provider for app-wide notifications

- **Database Setup**
  - TypeScript type definitions for database schema
  - Transaction table schema (ready for Phase 2)
  - Category table schema (ready for Phase 2)
  - Supabase client configuration for browser and server

- **Dashboard**
  - Protected dashboard layout with navigation
  - Responsive navigation bar
  - Dashboard home page with placeholder stats
  - Quick action buttons
  - Mobile-responsive design

- **Landing Page**
  - Marketing homepage with call-to-action
  - Automatic redirect to dashboard for logged-in users
  - Gradient background design

- **PWA Configuration**
  - Web app manifest for progressive web app support
  - Theme color and viewport configuration
  - Installable on mobile devices

- **Documentation**
  - Comprehensive README with project overview
  - Detailed SETUP.md with step-by-step instructions
  - Environment variable templates
  - SQL schema for database setup
  - Troubleshooting guide

#### Technical Stack
- **Framework:** Next.js 14.2.18
- **Language:** TypeScript 5.x
- **Database:** Supabase (PostgreSQL)
- **Authentication:** Supabase Auth
- **Styling:** Tailwind CSS 3.4.1
- **UI Components:** Radix UI primitives + shadcn/ui
- **Icons:** Lucide React
- **Build Tool:** Next.js with Turbopack support

#### Project Structure
```
✅ Authentication flows (signup, login, logout)
✅ Protected routes with middleware
✅ Responsive dashboard layout
✅ UI component library
✅ Database schema and types
✅ Environment configuration
✅ Build and deployment ready
```

### Coming Next

#### Phase 2: Core Features (Planned)
- [ ] Manual transaction entry (expenses and givings)
- [ ] Transaction list with CRUD operations
- [ ] Category management system
- [ ] Receipt upload functionality
- [ ] OpenAI Vision API integration for receipt scanning
- [ ] Dashboard statistics with real data
- [ ] Transaction filtering by date range
- [ ] Search functionality

#### Phase 3: Analytics & Reports (Planned)
- [ ] Visual charts with Recharts
- [ ] Period-based analytics (monthly, quarterly, custom)
- [ ] Category breakdown charts
- [ ] Spending trends visualization
- [ ] CSV export functionality
- [ ] PDF report generation

#### Phase 4: Polish & Enhancements (Planned)
- [ ] Dark mode support
- [ ] Advanced filtering options
- [ ] Budget tracking
- [ ] Spending predictions
- [ ] Push notifications
- [ ] Offline support
- [ ] Performance optimization

---

## Development Notes

### Build Status
✅ Production build successful
✅ All TypeScript types passing
✅ ESLint checks passing
✅ No security vulnerabilities in dependencies

### Current Features
- Full authentication flow working
- Protected routes enforced
- Responsive design verified
- Database schema ready for Phase 2
- All UI components tested and working

### Known Issues
None - Phase 1 is complete and stable

### Performance
- First Load JS: ~87-94 kB
- Lighthouse Score: Not yet measured (will measure in Phase 4)

---

**Format:** Based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
