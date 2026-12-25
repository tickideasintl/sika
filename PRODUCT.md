# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary:** an individual managing their own money who also gives regularly — tithes,
partnership, offerings, donations — and wants that giving tracked as deliberately as
their spending. They are motivated by stewardship, not by optimization: the question
they bring is "am I being consistent?" more than "am I being efficient?"

**Also served, without a separate product:** anyone tracking personal money. Giving is
never mandatory. A user who never records a giving transaction gets a complete,
coherent expense-and-income tracker with nothing nagging them about an unused pillar.

**Second workspace, same person:** sole traders, freelancers, and small-business owners
who need business money kept genuinely separate from personal money rather than tagged
inside one ledger.

**Invited member:** someone a workspace owner invites onto one set of books — a spouse,
a business partner, a bookkeeper — as an editor or a viewer.

**Operator:** the person who self-hosts the instance. Often the same person as the
primary user; sometimes a technical family member or church administrator hosting for
someone else. They care about the data never leaving their server.

*(Decided during init at the user's request: "everyone, but targeted at faith-motivated
individuals as well" — resolved as faith-motivated primary, general-purpose by
construction. Correct this if the emphasis is wrong.)*

## Product Purpose

Sika is a self-hosted personal and business finance manager. It records income,
expenses, and giving; imports bank files; tracks Recurring money, debts, money lent to
others, investments, budgets, and goals; and reports income, expenses, and giving by
period and category, with optional AI receipt scanning for capture.

*Sika* is Twi for "money".

Success is a user who still has accurate numbers in it three months later, because
entry was fast enough that they never fell behind, and because the record includes
the giving that other trackers make them approximate.

## Positioning

**Giving is a third kind of money movement, not a category of spending.** In the data
model it is a peer of income and expense (`transaction_type` enum: `income | expense |
giving`), with its own default categories, its own budgets, its own page, and its own
line in Reports and the category export. Trackers that treat tithes as an expense tag
can produce a total; they cannot answer "what did I give this year, separate from what I
spent" without the user maintaining the separation by hand.

**Reinforcing, not the headline:**

- Fully self-hosted, with **zero required third-party services**. Receipt scanning, S3
  storage, email, and Web Push do nothing until configured, so a default install sends
  nothing anywhere. When AI is configured it can point at any OpenAI-compatible endpoint
  including a local Ollama — the user chooses whether their receipts ever leave the
  building.
- Workspaces isolate personal from business at the data layer, not by convention. Every
  feature is workspace-scoped.

*(Decided during init at the user's request. The claim is structural and defensible
today; it is a position, not a measured market finding.)*

## Operating Context

- Entry happens in small moments — after a purchase, after a service, at the end of a
  week — often one-handed on a phone. The app is a PWA and mobile-first responsive;
  desktop is where review, reporting, and setup happen.
- Giving is frequently cash or bank transfer with no receipt, entered from memory, and
  often on a rhythm (weekly service, monthly partnership) rather than ad hoc.
- Users switch workspaces mid-session; the active workspace is a persistent, visible
  piece of state, and being wrong about which one is active corrupts the record.
- Reporting has real deadlines behind it: tax year, financial year-end, annual giving
  summaries. CSV, printable, and PDF statements and a full workspace export exist so the
  numbers can leave the app.
- Money also arrives in batches, when a bank file is downloaded and imported. Imported
  rows are flagged for review unless a transaction rule marks them reviewed or they
  match Recurring money that was already expected.
- The instance bootstraps with one operator account via `SIKA_SETUP_TOKEN`. That account
  may own many personal and business workspaces, and may invite other people onto a
  workspace as members (household sharing). An invitation is a link the owner copies and
  shares by hand, so adding a person never needs a mail server. Isolated multi-user
  (several private accounts on one server, each with their own unshared books) is still
  not the same thing and is not offered as a separate product mode.
- Security posture (shipped in v1.0.0): public self-registration is not open. An empty
  instance is claimed once via a server-side setup token (`SIKA_SETUP_TOKEN`); after the
  first account exists, signup is closed at the auth API, not only in the UI, unless the
  request carries a valid workspace invitation. There is no admin tier — the first
  account is an ordinary user; the setup token is bootstrap authority, not a product
  role.
- Deployment is Docker Compose or Dokploy on the user's own server; migrations run at
  startup. Backups are the operator's job, with `npm run backup:create`,
  `backup:validate`, and `backup:restore` as the shipped commands.

## Capabilities and Constraints

**Present:**

- Email/password auth (Better Auth); no admin tier — the first account is an ordinary
  user. Creating it requires the operator's server-only `SIKA_SETUP_TOKEN`. Further
  people join a workspace by invitation, as members. Members change their own password
  in Settings. A forgotten password is reset by an emailed link when SMTP is configured,
  or by the operator with `node reset-password.mjs <email>` in the container.
- Workspaces: `personal` and `business` types, multiple allowed, each with one home
  currency that every total and report uses. It is fixed once the workspace holds money
  records. The owner can correct a wrongly chosen one in Settings, which relabels the
  workspace, its accounts, and its giving reserves together and converts nothing.
  Isolation of the books is the workspace, not the owner. Members sign in as themselves
  and the server checks their role on each workspace request, but the rows they add are
  stored under the workspace owner, so the ledger does not show who entered what. Only
  review assignment and review history name the person. Most screens show a viewer the
  same controls as an editor; the server refuses the write.
- Transactions: `income`, `expense`, `giving`; CRUD, search, type/category/date-range
  filtering at the database level. Transactions can carry a payee, tags, and notes,
  optionally belong to a financial account, and carry pending, cleared, or reconciled
  status. A payment in another currency keeps the original currency, the original
  amount, and any fee included in the home amount; the rate is worked out from them.
  A payment can be marked as a refund. It keeps the direction it moved, and lowers what it
  undoes on the day it moved: money back from a supplier lowers spending in its category, and
  money paid back to a client lowers income. A total can go below zero, and says so. Sika
  suggests refunds and never marks one. Giving, HMRC payments, payments on an ordinary
  invoice, and payments that settle Recurring money cannot be marked. A refund is not linked
  to the purchase it undoes.
- VAT, for a UK business on the standard scheme: off until the owner of a business
  workspace kept in pounds turns it on in Settings, with a start date and what was owed
  to HMRC then. Each payment can record the VAT inside it, where not checked and no VAT
  are different answers, and payments to and from HMRC have their own mark. The owner
  says how VAT is accounted for: by invoice date, or when money moves for HMRC's Cash
  Accounting Scheme. Payments apply until they do, and invoices stay hidden outside the
  first. The VAT page shows roughly what to set aside altogether and in each VAT quarter,
  what counts in it, and which payments need checking. It is a guide, not a VAT return,
  and Sika files nothing. VAT cannot be turned off once recorded, or while a project
  price, a client's bill, or an invoice uses it. Reports,
  budgets, projected income, safe to spend, and stewardship allocations count each
  payment without its VAT, so payments to and from HMRC count as nothing and a payment
  nobody has checked counts in full. Safe to spend also takes off VAT still to
  come back. Account balances, days of runway, matching, statements, client totals
  apart from margin, and amounts still to pay keep the full amount, because they follow the bank. Net worth
  takes off VAT owed, or adds a refund due, worked out from payments and never from
  invoices. It counts only payments the account balances reflect: not pending ones, and
  not one with no account unless it is from before every account's opening date. The
  Flat Rate Scheme, partly exempt sales, and margin schemes are not covered.
- Invoices, while VAT counts by invoice date: a record of one sent or received, with its
  number, date, total, and VAT, on a project or on none. It decides when VAT counts and
  where the payments on it count. It is no money of its own, because the payment is still
  the money. A sent one can be linked to a client, or takes the client of its project.
  Payments are matched to it, in part or across several invoices, and then hold the VAT it
  gives them. Each part counts on its invoice's project, or for its client when it is on
  none, and the rest counts where the payment is recorded, so one payment can cover a
  project and costs billed to a client. It stays one payment everywhere else.
  The amount for each is filled in and can be changed. A credit note reduces one invoice,
  never by more than its total or its VAT, and takes its VAT off when each refund matched to
  it moved, or on its own date for any part with no refund. A supplier's invoice unpaid
  after six months says that its VAT may have to be paid back, which no figure includes.
  An invoice never changes what a client owes for costs billed to them. A sent credit note
  lowers it by the part someone says is for those costs, less what was paid back, and says
  so when its invoice has no client. A project's price is not in that total. If the client
  had already paid, the difference shows as money owed to them. The part of a payment
  matched to a credit note as a refund is money out for that client, and is never billed
  back. Nor is a payment to them that is marked as a refund.
  VAT in money received before a sent invoice counts the day it arrived, and a payment
  with no invoice counts the day it moved. Sika warns when an invoice and a payment look
  like the same sale and are not matched. It never makes, sends, or chases invoices, and
  matches nothing by itself.
- Projects, listed in business workspaces: a job with a price. A project has an optional
  client, what is sold (quantity, supplier price, sale price), other costs in five groups
  (samples, production, shipping and duty, partners, other), and a status of active,
  finished, or cancelled. Its payments are ordinary transactions attached to it and to
  one of its costs, never a second ledger, so attaching one changes no report. Figures
  are worked out on read: expected profit, received less spent, what the client still has
  to pay, what is still owed, plan against actual, profit and break-even per unit, and
  the VAT left for HMRC. Profit leaves VAT out; amounts still to pay include it. A
  supplier price can be in another currency at an expected rate, and what is left is
  worked out in that currency. A partner has a fixed amount, a share of the profit after
  every other cost, or both; a share is an estimate until the project is finished and the
  client has paid in full, and is zero on a loss. A payment on a project has no client of
  its own, so project money stays out of the client's totals and statement. Only the part of
  a payment that counts on the project is in its figures. Projects hold no stock or payment
  stages, and an invoice with no payment on it never changes their figures.
- Imports: CSV (a signed amount or separate debit and credit columns), OFX/QFX, QIF, and
  CAMT.053, with saved import profiles, a preview, and a duplicate check. Rows that state
  another currency, or an amount with more than one reading, are refused; when a file
  names no currency, the review says which one it will be read as. When every date fits
  both day first and month first, the review shows the reading and lets the user switch.
  A row can be recorded as a transfer with another account. Sika asks whether a row is
  the other side of a transfer, or a payment already typed in, whether in the same
  account or with none yet, which then joins the account. It imports nothing until each
  question is answered. A fee on a transferred row is recorded as spending, apart
  from the transfer. Column layouts for Wise and Revolut statements are built
  in but have not been checked against files from either company. Transaction
  rules can set category, tags, client, and reviewed state on future imports.
  Transactions flagged for review can be assigned to a member, and each review change is
  kept as history.
- Financial accounts: asset and liability accounts, opening and derived balances,
  linked transfers that never enter income/expense/giving reports, statement
  reconciliation, and account balances included in net worth. A transaction can be
  changed to a transfer unless something relies on it, such as recorded VAT, a client, a
  project, a recurring payment, or a reconciled balance that would move. Historical
  transactions remain explicitly unassigned until the user places them.
- Categories: 10 default expense, 8 default giving, 8 default income, plus custom,
  color-coded, per workspace.
- Budgets: monthly / quarterly / yearly, per expense and giving category, with live
  spent-vs-allocated progress, copy-forward into the next period with or without the
  unspent remainder, and an optional monthly envelope plan per workspace.
- Projected income: the same periods for income categories, compared with
  recorded income so a month has an expected total before it is received.
  Workspace-scoped, so personal and business projections stay separate.
- Giving workspace: recipients and their funds; one-time, monthly, quarterly, and yearly
  commitments compared with what was given; supporting documents on a gift, when storage
  is configured, and a list of gifts that have none; and an annual summary by recipient
  and fund with CSV export. Optional **stewardship allocations** set aside a share of
  cleared income in named reserves; a reserve is not a gift until one is recorded
  against it. Changing the VAT on income, or marking a refund, corrects what was set
  aside, never a gift already recorded. These are personal records, not official tax receipts.
- Recurring money (expected income, expense, or giving on a day of the month), settled
  only through Transactions: logging a payment creates one, and an imported transaction
  can match one. The Outgoings page creates monthly expenses only; income, giving, and
  quarterly or yearly schedules exist in the API without a screen to add them.
- Financial calendar: a month of expected income, expenses, giving, and debt payments,
  each with what has been settled and what is outstanding.
- Investments (stock, crypto, forex, property, business, savings, other) with
  return/dividend/sale/partial-sale/loss/fee events; goals with contributions and
  spending, and a monthly amount to reach a dated target; net-worth rollup of accounts,
  investments, loans given, debts, and VAT owed or due back. It is worked out on read,
  with no history kept.
- Loans given, with repayments, status, and **monthly interest**. A loan carries
  a per-month rate charged to the borrower; interest is simple, never compounded,
  and accrues on the declining principal, in whole months ticking on the loan
  date's day-of-month — a figure the borrower can check by hand. The loan page
  shows the interest assumed when the term was agreed, the interest accrued to
  date, what settles the loan today, and a month-by-month schedule whose rows sum
  to the total; a settlement-date control projects what a further delay costs
  without recording anything. Repayments settle principal first, so cash above
  principal counts as interest paid. Writing a loan off freezes accrual at that
  date. Interest is derived on read and never stored: `outstanding_balance` stays
  principal only, and outstanding interest is reported beside it rather than
  inside it, so unpaid interest never enters net worth as an asset.
- Clients (business workspaces) / people (personal), with the costs carried on their
  behalf. Recurring money can name the payee it is paid to and the client it is really
  for, on one of four terms: **own cost**, **at cost**, **fixed price**, or **in
  retainer**. Transactions can be attributed to a client so money coming back is matched
  against money fronted. Recovery accrues when a cost is actually paid, not when it is
  scheduled, and the shortfall is cumulative and floored at zero so a renewal settled
  late does not read as a permanent leak. A recovered cost is still an expense and its
  recovery is still income: the two are never netted in the ledger, only in the client
  view. The Outgoings page splits the monthly total into your own overhead and what is
  carried for others. A client's statement downloads as a PDF. While VAT is on, each billed
  cost says how VAT works on the client's bill: **plus VAT**, which recharges the cost
  without any VAT reclaimed on it and adds VAT; **including VAT**, for a fixed price; or
  **no VAT**, which passes on exactly what was paid, for what HMRC calls a disbursement.
  A cost nobody has chosen for is billed as what was paid. What a client owes includes
  that VAT, and their margin leaves VAT out once a cost has a choice. A new choice leaves
  months already paid alone unless asked. It never adds to the VAT page, and a statement
  says it is not a VAT invoice. Credit notes and refunds of them have their own lines on it.
- Debts and credits (credit card, loan, mortgage, overdraft, other) with balance
  snapshots, payments, and per-cycle **statements**: opening and closing balance,
  interest and fees charged, minimum payment, and the interest rate that cycle implies
  shown against the APR on file. When a statement prints several APRs at once, interest
  can be split into per-APR lines (a 0% balance transfer next to purchases), each with
  the rate it implies against its own APR, alongside a single blended statement rate.
  A payment recorded on a debt counts as an expense, unless the debt is marked
  **payments are already in my transactions**: the user's word that its payments, or the
  purchases they pay for, are recorded as transactions, so those are the expense and the
  debt's payments are left out of every spending figure. The setting is off until the
  user turns it on, covers past and future payments alike, and never touches the balance
  or payment history. It is all or nothing per debt; payments are not matched to
  individual transactions. Statement interest is reported as cost of borrowing and is
  deliberately never added to expense totals — the payment, or the transactions that
  record it, is already counted and the interest sits inside it. A statement can be read
  from a PDF, CSV, or text file and checked before it is saved. A debt can be linked to
  a liability account so one balance is not counted twice.
- Analytics: a trend chart (Recharts) and category breakdowns, period filters,
  comparison with the previous period or the same period a year earlier, and a category
  CSV export.
- Statements and exports: a week, month, or quarter of transactions as CSV or a
  printable page, with the original currency, amount, fee, and rate of payments in other
  currencies, and the VAT in each payment while VAT is on; a whole workspace as JSON, or as a ZIP that includes attached files.
- Notifications: an in-app inbox for money due within seven days, transactions to
  review, budgets near or over their limit, and, once backup reporting is configured, a
  validated backup that is missing or older than 48 hours. Email and Web Push delivery are optional and
  need the operator to configure them and schedule the dispatcher.
- Receipt scanning via any OpenAI-compatible vision endpoint, configured per user in
  Settings, with an API key if the provider needs one. The scan fills in the details
  for the user to review and save. A receipt in another currency fills the original
  amount and leaves the home amount for the user to enter. The image is kept only when S3-compatible storage is
  configured and the upload succeeds; otherwise the form says it was not kept.
- First-run onboarding card: workspace currency, optional first budget, optional first
  transaction.
- Light/dark/system theming with dark as the default, toast notifications,
  `prefers-reduced-motion` honored.
- Installable PWA; the service worker caches only static assets (icons, manifest,
  favicon, and immutable build files) and never authenticated pages or financial data.
- A separate mobile app in `mobile/` (Expo, iOS and Android), at an early stage. It
  keeps its own local ledger on the device: accounts, quick entry, stewardship reserves,
  and encrypted backup files. It does not connect to a Sika server or sync with the web
  app, and CI does not build or test it.

**Constraints:**

- Next.js 16 App Router, React 19, TypeScript, PostgreSQL + Drizzle, Tailwind v4 with
  `@theme` tokens in `app/globals.css`, shadcn/ui + Radix primitives, lucide-react
  icons, Bricolage Grotesque and Geist via `next/font` (self-hosted at build time).
  New UI works within this system rather than adding a parallel one.
- **A default install must remain fully functional with no third-party API keys.** Any
  feature depending on an external service degrades to an explicit, non-blocking
  opt-in. This is a product commitment, not a current convenience.
  *(Decided during init at the user's request.)*
- Each workspace has one home currency, from a fixed list of 10 (GBP default, plus USD,
  EUR, NGN, KES, ZAR, CAD, AUD, GHS, INR), kept as `SUPPORTED_CURRENCIES` in
  `packages/core/src/money.ts`. A workspace that already has another one keeps it. Every
  amount is in the home currency. A transaction can also
  record what was sent or received in any current ISO currency, but totals never convert:
  they add the home amount the user entered. Accounts, budgets, debts, loans, and
  investments are home currency only, and Sika does not look up exchange rates.
- Copy is English only; no i18n layer exists.
- MIT licensed and public at `github.com/tickideasintl/sika`. Anything shipped is
  readable by self-hosters and contributors.

**Decided — registration and multi-person access:**

- **Bootstrap (v1.0.0):** operator sets `SIKA_SETUP_TOKEN` at deploy; first visitor
  who knows the token creates the first account. Empty-DB open signup is rejected
  because a public instance could be claimed by a bot before the operator arrives.
  The setup token is bootstrap authority, not a product role.
- **Household sharing (shipped):** several identities on one workspace via memberships
  and roles (owner / editor / viewer), provisioned by invitation. A workspace is the
  books; members sign in as themselves and hold a role on those books. Isolation of
  money records is the workspace, not the owner.
- **Vocabulary (do not conflate):**
  - *Isolated multi-user* = several private accounts on one server, each with their
    own workspaces (Firefly-style). Still not shared books. Not offered.
  - *Household sharing* = several identities on one workspace via memberships and
    roles. This is present.

**Undecided:**

- Whether isolated multi-user is ever offered, and what the mail-free provisioning
  path would be (likely operator CLI, not open registration).
- What the mobile app is for.
- Whether bank integration, when it arrives, is allowed to break the zero-third-party
  default (it would need to be opt-in to comply).

## Brand Commitments

**Binding:**

- The name **Sika**, and its meaning — Twi for "money". The rename from SurplusWise is
  shipped in `CHANGELOG.md`, the npm package, the PWA manifest, and the git remote. The
  local directory name `SurplusWise` is legacy and carries no authority.
- MIT license, and attribution to TickIdeas Intl as the publishing org.
- Voice as it stands in shipped copy: plain, concrete, unhyped. "Sika is Twi for money.
  It stays on your server, and it stays legible." No growth-hacking tone, no exclamation
  marks, no financial-guru urgency.
- Giving is named respectfully and never euphemized, ironized, or upsold.

**Explicitly not binding:**

- The current visual direction — the Sika mark in `public/brand/`, the `#0B0B0D`
  dark canvas recorded as `manifest.json` `theme_color`, the Bricolage Grotesque
  and Geist pairing, and the semantic money palette. A future direction may replace
  all of it.

  These are **chosen, not inherited**: the mark was approved against a specific
  direction and the rest is documented in `DESIGN.md`. Not binding means a
  deliberate redesign may replace them — it does not mean they are free to drift.
  Changing any of them means regenerating `public/icon-192.png`,
  `public/icon-512.png`, `public/apple-touch-icon.png`, `public/og-image.png` and
  `manifest.json` `theme_color` together.

*(Decided during init at the user's request; updated after the Sika brand and the
Quiet Ledger redesign shipped, which replaced the original scaffold defaults — a
wallet glyph, `#3b82f6` blue, and Plus Jakarta Sans.)*

## Evidence on Hand

- **Real:** the running application and its feature set; the public MIT repository and
  CI; `README.md`, `CHANGELOG.md`, `docs/` (setup, migration, backup and restore,
  go-live checklist, roadmap); `prd.md` as origin document.
- **Absent — must not be fabricated:** user counts, install counts, GitHub stars,
  testimonials, case studies, named customers, press, awards, funding, uptime figures,
  benchmark results, and any measured accuracy claim for receipt scanning.
- The numbers in `prd.md` §6 (90% receipt-capture accuracy, 70% 30-day retention, 4/5
  satisfaction) are **stated goals, never measured**. They may not appear anywhere
  user-facing as achievements.
- There is no pricing, no plans, and no paid tier. Sika is free and self-hosted.
- The only PDF is a client's statement. Reports export as CSV, and transaction
  statements as CSV or a printable page. Do not describe PDF reporting as a feature
  until it exists.

## Product Principles

1. **Giving keeps its own line.** Anywhere money is summarized, categorized, budgeted,
   or exported, giving is visible as its own thing — never folded into expenses to
   simplify a chart.
2. **Entry speed protects the record.** The value of the app is a record that stays
   accurate. Any friction added to capture costs more than the feature it enables.
3. **Nothing leaves the server unless the user sent it.** External calls are opt-in,
   named, and reversible. The default install is silent.
4. **The active workspace is never ambiguous.** Personal and business separation is a
   promise; any UI where a user could enter data into the wrong workspace breaks it.
5. **Say only what is true.** No invented proof, no aspirational metrics presented as
   results, no urgency about someone else's money.

## Accessibility & Inclusion

- **WCAG 2.2 AA is the standard for new and changed UI.** The existing surface has not
  been audited against it; `docs/IMPROVEMENTS.md` carries an open AA audit item. New
  work meets the bar; legacy screens are brought up as they are touched.
  *(Decided during init at the user's request.)*
- Non-negotiables given the domain: numeric data is never conveyed by color alone
  (over/under budget, positive/negative net worth, debt vs asset must carry text or
  shape); amounts use tabular figures; touch targets meet 24px minimum with comfortable
  spacing for one-handed phone entry.
- Radix primitives supply the interaction semantics; keep them rather than rebuilding
  controls.
- `prefers-reduced-motion` is already honored globally in `app/globals.css` and must
  stay honored.
