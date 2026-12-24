---
name: Sika
description: A quiet ledger for income, expenses, and giving.
colors:
  primary: "hsl(240 6% 5%)"
  primary-foreground: "hsl(45 20% 96%)"
  background: "hsl(45 15% 97%)"
  foreground: "hsl(240 6% 5%)"
  card: "hsl(0 0% 100%)"
  sunken: "hsl(45 12% 95%)"
  track: "hsl(45 8% 89%)"
  muted: "hsl(45 12% 93%)"
  muted-foreground: "hsl(240 4% 42%)"
  border: "hsl(45 8% 88%)"
  ring: "hsl(157 72% 26%)"
  destructive: "hsl(0 84% 60%)"
  brand: "hsl(157 72% 26%)"
  income: "#1447e6"
  income-surface: "#eff6ff"
  expense: "#c70036"
  expense-surface: "#fff1f2"
  giving: "#007a55"
  giving-surface: "#ecfdf5"
  obligation: "#bb4d00"
  obligation-surface: "#fffbeb"
  dark-income: "#8ab4ff"
  dark-expense: "#ff8a9b"
  dark-giving: "#6fe3b0"
  dark-obligation: "#ffc46b"
  dark-background: "#0b0b0d"
  dark-card: "#141416"
  dark-sunken: "#0f0f11"
  dark-track: "#22222a"
  dark-foreground: "#f4f3ef"
  dark-primary: "#f4f3ef"
  dark-muted: "#1c1c20"
  dark-muted-foreground: "#96959d"
  dark-border: "hsl(240 6% 16%)"
  dark-brand: "#7ee0a8"
  hero: "hsl(157 45% 11%)"
  hero-ink: "hsl(150 55% 96%)"
  hero-accent: "hsl(150 63% 68%)"
  hero-muted: "hsl(146 22% 68%)"
  hero-debt: "hsl(33 46% 12%)"
  hero-debt-ink: "hsl(35 100% 85%)"
  hero-debt-muted: "hsl(33 32% 58%)"
  dark-hero: "#10291d"
  dark-hero-ink: "#f1fbf5"
  dark-hero-accent: "#7ee0a8"
  dark-hero-muted: "#9bc0ab"
  dark-hero-debt: "#2a1f10"
  dark-hero-debt-ink: "#ffe0b0"
  dark-hero-debt-muted: "#b79a70"
typography:
  display:
    fontFamily: "Bricolage Grotesque, Geist, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Bricolage Grotesque, Geist, system-ui, sans-serif"
    fontSize: "1.9375rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Bricolage Grotesque, Geist, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Geist, system-ui, -apple-system, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: "Geist, system-ui, -apple-system, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1
  label:
    fontFamily: "Geist, system-ui, -apple-system, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1
  amount:
    fontFamily: "Geist, system-ui, -apple-system, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.43
    fontFeature: "tnum"
  figure:
    fontFamily: "Bricolage Grotesque, Geist, system-ui, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
rounded:
  control: "0.6875rem"
  control-compact: "0.625rem"
  tab-slot: "0.8125rem"
  overlay: "0.75rem"
  tile: "1rem"
  surface: "1.125rem"
  hero: "1.25rem"
  placeholder: "0.375rem"
  pill: "9999px"
spacing:
  tight: "0.5rem"
  snug: "0.75rem"
  base: "1rem"
  section: "1.5rem"
  page: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "2.375rem"
    padding: "0 0.9375rem"
  button-primary-hover:
    backgroundColor: "{colors.primary}"
    opacity: 0.9
    textColor: "{colors.primary-foreground}"
  button-outline:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "2.375rem"
    padding: "0 0.9375rem"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    height: "2.375rem"
    padding: "0 0.9375rem"
  input-field:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    height: "2.75rem"
    padding: "0.5rem 0.875rem"
  input-field-entry:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    height: "2.75rem"
    padding: "0.5rem 0.875rem"
  select-trigger:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "0.5rem"
    height: "2.5rem"
    padding: "0.5rem 0.75rem"
  card-surface:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.surface}"
    padding: "1.5rem"
  nav-item-active:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.control-compact}"
    height: "2.5rem"
    padding: "0 0.625rem"
  stat-tile:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.tile}"
    padding: "1.125rem"
  type-tile-income:
    backgroundColor: "{colors.income-surface}"
    textColor: "{colors.income}"
    rounded: "0.5625rem"
    size: "1.75rem"
  type-tile-expense:
    backgroundColor: "{colors.expense-surface}"
    textColor: "{colors.expense}"
    rounded: "0.5625rem"
    size: "1.75rem"
  type-tile-giving:
    backgroundColor: "{colors.giving-surface}"
    textColor: "{colors.giving}"
    rounded: "0.5625rem"
    size: "1.75rem"
---

# Design System: Sika

## Overview

**Creative North Star: "The Quiet Ledger"**

Sika looks like a well-kept book of accounts, not a trading terminal. The page is a
near-black canvas by default, with a warm paper counterpart in light mode. Structure comes
from hairline borders, not from shadows or filled panels. Chrome recedes — the sidebar is
a single hairline rail, cards are almost borderless, buttons are modest — so that the only
things with real presence on screen are the numbers and the four colors that tell you what
kind of money you are looking at.

The system's discipline is restraint with one licensed exception. Everything neutral is
genuinely neutral: low-saturation greys, a narrow range of type weights, surfaces flat at
rest. Against that, four saturated hues carry the entire semantic load — inflow, outflow,
giving, obligation — and they are meant to appear nowhere else. A colored pixel in Sika
means money changed meaning. That is what makes the ledger quiet: not that it is grey, but
that its color is never spent on decoration.

Density is comfortable rather than compressed. Cards breathe at 24px (20px on a phone),
dashboard sections at 26px, and entry inputs and buttons grow to 44px on the paths where a
thumb does the work. Nothing is crowded, nothing is precious. The register is *trustworthy
and unhurried* — a record you can sit with for three years — and it explicitly rejects
both the dark glassmorphic crypto-terminal look and the gamified budgeting app with
streaks, confetti, mascots, and emoji-as-interface.

**Key Characteristics:**
- Near-black ground (`{colors.dark-background}`) with cards a shade lighter above it, and wells a shade darker below; light mode is the warm-paper counterpart
- Hairline borders at fractional opacity doing all the separation work
- Four semantic finance hues, reserved for financial meaning
- Tabular figures on every comparable number
- Radius that scales with surface size: 11px controls → 16px tiles → 18px cards → 20px
  heroes
- Shadows reserved for things that genuinely float; flat everywhere else
- Full light/dark parity via a single class-scoped token override

## Colors

Two palettes coexist: a desaturated neutral system carrying every surface, border, and
piece of text, and a small saturated set that exists only to classify money.

### Primary

- **Contrast Slab** (`{colors.primary}`): the primary action is a neutral, not a hue —
  cream on near-black in dark, ink on paper in light. At 17.7:1 in dark and 18.1:1 in
  light it is the highest contrast pairing in the system, and because it carries no hue,
  pressing a button can never be mistaken for reading a money figure. Filled primary
  buttons first; it also marks the selected state of small controls, such as a switch that
  is on, and today's date in the calendar.
- **Sika Mint** (`{colors.brand}` / `{colors.dark-brand}`): interface accent and non-money
  chrome — the workspace chip, focus rings, the selection highlight, links on the sign-in
  screens, and a review assignee's name. Darkens to a forest step in light mode so it
  clears AA on paper. Bound by the Mint-Is-Chrome Rule below; the logo palette lives in
  `docs/BRAND.md`.

### Secondary

The semantic finance set. These are the only saturated colors in the product, and each one
is bound to a single financial meaning across every screen and chart of the web app.

- **Inflow Blue** (`{colors.income}`): income. Money arriving.
- **Outflow Rose** (`{colors.expense}`): expenses. Money leaving. Also carries negative
  net worth and destructive-adjacent financial actions.
- **Giving Green** (`{colors.giving}`): giving — tithes, partnership, offerings. A peer
  of the two above, never a shade of expense.
- **Obligation Amber** (`{colors.obligation}`): liabilities, debts, and bills falling
  due. Caution, not alarm.

The mobile app in `mobile/` does not share this set. Its palette is its own, in
`mobile/src/theme.ts`, and there income is green and giving is amber.

Each is a **token, not a palette step**: `text-income`, `bg-giving-surface`,
`text-obligation-foreground`. The token carries its own dark-mode value, so a money type
cannot be coloured correctly in one theme and wrongly in the other. Each has three parts —
the ink itself, a `-surface` tint for the tile or row it sits on, and a `-foreground` for
the rare case where the money type is the fill rather than the ink.

The light values are the 700 step, not the 600 step the system originally used. 600 fails
WCAG AA on white for giving (3.65:1) and obligations (3.20:1), and only scrapes it for
expenses (4.48:1). Every token above clears 4.5:1 on the page, on card white, and on its
own surface tint, in both themes.

### Chart ramps

A chart that breaks down one money type stays within that type's hue. The expense
breakdown on Reports, for example, uses six `--color-expense-chart-*` tones rather than
borrowing Income Blue, Giving Green, or Obligation Amber to distinguish expense
categories. Multi-series charts use the semantic token for each series.

### Neutral

- **Paper** (`{colors.background}`): the page ground. Deliberately off pure white so
  card surfaces can sit above it without a border.
- **Card White** (`{colors.card}`): raised surfaces — cards, dialogs, popovers, dropdowns.
- **Sunken** (`{colors.sunken}`): surfaces that sit *below* the card — inputs, table
  header bands, nested wells. Cards rise, wells drop; that difference is what tells you a
  field is a hole you can type into rather than a tile you can click.
- **Track** (`{colors.track}`): progress and meter rails. Never a money colour — the fill
  carries the meaning, the rail is chrome.
- **Ink** (`{colors.foreground}`): primary text, headings, and figures.
- **Graphite** (`{colors.muted-foreground}`): labels, secondary text, captions, inactive
  navigation, and every icon that is not carrying semantic color.
- **Wash** (`{colors.muted}`): filled quiet surfaces — secondary buttons, active
  navigation, hover states, skeletons.
- **Hairline** (`{colors.border}`): all borders and input strokes. Used at 60–70% opacity
  in most places, which is the system's actual signature separator.

### Hero surfaces

Two tinted grounds carry the app's two biggest figures and the sign-in panel, and nothing
else:

- **Forest** (`{colors.hero}` with `hero-ink`, `hero-accent`, `hero-muted`): the dashboard
  net-position slab and the panel beside the sign-in form.
- **Ember** (`{colors.hero-debt}` with `hero-debt-ink`, `hero-debt-muted`): the debts page
  total-owed slab, and the net-position slab when the period runs a deficit.

Both grounds are dark in both themes, so money drawn on one always takes its dark-mode
value.

A hero is a surface in its own right, not a card with a background colour: it brings its
own ink and muted step because neutral Ink would not clear contrast on the tint. Do not
put body copy, tables, or form controls on one. A hero holds one anchor figure, one
sentence, at most one small control, and — set apart to the side — a cluster of no more
than two supporting stats. The moment it needs a third, it wants to be a card.

Dark mode is where this palette was designed; light is the derived counterpart. Ground
drops to `{colors.dark-background}`, cards rise to `{colors.dark-card}` (lighter than the
page — surfaces gain light as they rise), wells drop to `{colors.dark-sunken}`, and the
semantic four soften rather than brighten: on a near-black canvas the old 400 step glared,
so each hue lost saturation and gained lightness. All four clear 7.5:1 on both the page
and a card.

### Named Rules

**The Earned Ink Rule.** Saturated color appears only where money changes meaning. If a
colored element is not classifying an amount, a category, or a financial state, it should
be Ink, Graphite, or Hairline. Decoration does not earn color in this system.

> **Current exceptions.** A few states that are not money borrow a money token: unread
> notifications and the *Review* tag on a transaction (amber), and the matched, duplicate
> and invalid counts in an import (blue, amber and rose). Categories also carry a colour
> the user picks, shown only as a swatch in Settings.

**The Chrome-and-Amount Rule.** Chrome is for things you click; a money token is for an
amount. Never colour a figure with a chrome token, and never apply Inflow Blue to a
button, link, or focus ring.

**The Token-Or-Nothing Rule.** A money type is coloured with its token — `text-income`,
`bg-expense-surface` — and never with a raw palette class. `text-emerald-600` in a
component is a bug even when it looks right: it has no dark-mode value, it is not
contrast-checked, and it detaches the colour from the meaning. Raw palette steps remain
fine for things that are not money: a status tick, a decorative accent.

**The Single-Type Chart Rule.** A breakdown of one money type uses a tonal ramp of that
same type. An expense category may be a lighter or darker Outflow Rose; it may never turn
Income Blue, Giving Green, or Obligation Amber merely to make the slices different.

> **Tension, resolved.** Signal Blue and Inflow Blue used to be the same colour, and two
> rounds of contrast tuning only reduced the collision. The 2026 redesign resolved it by
> moving the primary off blue entirely: the primary action is now a neutral contrast slab,
> so blue means income and nothing else. The tension moved rather than vanished — see the
> Mint-Is-Chrome Rule for its new home.

**The Giving-Is-Not-Green-Money Rule.** Giving Green marks giving specifically, not
"positive" generally. Income is blue. Do not let a chart, a badge, or a summary card
recruit Giving Green to mean "good" or "up" — it collapses the distinction the product
exists to make.

> **Where this bites in practice.** Investment gains, shrinking debt balances, loan
> repayments, paid outgoings, valid import rows and under-budget states are all things a
> designer will reach for green to express. All of them are neutral ink here. The tick
> glyph and the words *Paid*, *Repaid*, *under budget* already carry the meaning; the
> colour would only duplicate it, and the duplicate costs the giving distinction. The 2026
> redesign arrived colouring every one of these `#6FE3B0` and each was reverted to ink on
> import. One marker still departs from this: the settled tick in the financial calendar
> is Inflow Blue whatever the event's type.

**The Mint-Is-Chrome Rule.** Sika Mint (`{colors.brand}` / `{colors.dark-brand}`) is
non-money chrome: the workspace chip, the focus ring, the selection highlight, and links
on the sign-in screens. It is adjacent in hue to Giving Green, so the line has to be
absolute — Mint never colours a figure, a badge on an amount, a chart series, or a table
cell. If a mint pixel sits next to a number, it is a bug.

> **Tension, acknowledged.** Mint and Giving Green are closer to each other than Signal
> Blue and Inflow Blue ever were. They are kept apart by *role* rather than by hue: money
> lives in the content column and Mint mostly lives in the chrome around it. One place in
> the current UI breaks that separation: a transaction's review assignee is a Mint pill on
> the same row as its amount. A full resolution means moving Mint off green — worth doing
> if the two are ever seen to collide.

## Typography

**Body / Control / Label Font:** Geist (with `system-ui`, `-apple-system`, `sans-serif`),
exposed as `--font-sans` and applied by `font-sans` on `<body>`.

**Display Font:** Bricolage Grotesque, exposed as `--font-display` and applied with the
`font-display` utility. It is reserved for **figures and headings** — the net-position
number, page `<h1>`s, `CardTitle`, stat values, the sign-in headings. It never sets prose,
labels, controls, or table body text, so an amount inside a row is Geist.

**Character:** Geist is a neutral grotesque that stays crisp at 11px label sizes and gets
out of the way, which is what a ledger's UI strings need. Bricolage Grotesque carries the
personality: slightly condensed, high contrast at large sizes, with tight negative
tracking (-0.015em to -0.035em) that lets a £-figure sit large without shouting. The
pairing is the point — the figure a surface exists to show is in the display face and its
label is not, so the eye finds the figure before it finds the label. Weight range stays
narrow: 400 for prose, 500 for controls, 600 for headings and figures.

> **Why two families now.** The system ran on one family (Plus Jakarta Sans) until the
> 2026 redesign, on the principle that a ledger does not need a display face. The
> redesign inverted that: with ten equal-weight cards replaced by one hero figure, the
> figure had to carry hierarchy on its own, and a single family at one weight step could
> not do it. Two families, strictly divided by role, buys that hierarchy without adding a
> third weight.

> **How the families are wired.** `app/layout.tsx` self-hosts both via `next/font/google`
> and exposes them as `--font-geist` and `--font-bricolage`; `app/globals.css` maps those
> into `--font-sans` and `--font-display` inside `@theme`. That is the whole chain, and
> it is deliberately the only one — a previous `@import` from `fonts.googleapis.com` and
> a competing `body` font-family declaration were removed because the utility class
> silently beat the base rule (utilities win over base regardless of specificity),
> leaving the app rendering in the system stack while making an external request on every
> page load. Change a family in exactly one place: the `next/font` call, then the
> matching `--font-*` mapping.

### Hierarchy

- **Display** (600, 2rem, leading 1.1, -0.03em): the `h1` on the sign-in and signup
  screens; *Sign in* drops to 1.75rem below `sm`. The sentence on the Forest panel beside
  it is 2.125rem.
- **Headline** (600, 1.9375rem, 1.5625rem below `sm`, leading 1.1, -0.025em): the page
  `h1` inside the dashboard. One per screen, top-left. A debt's own page uses
  1.6875rem and a loan's 1.5rem.
- **Title** (display face, 600, 1rem, leading-none, -0.015em): card titles and section
  headings. Dropped from 1.125rem when the display face arrived — Bricolage carries more
  presence per pixel than the old single family did.
- **Body** (400, 0.875rem, 1.5): the default text size across the entire application. The
  app is built at 14px, not 16px. Input values are set at this size too.
- **Control** (500, 0.8125rem): buttons, and at 0.84375rem navigation items and the
  leading text of a row. This is the weight of outline, ghost and secondary buttons.
  Filled primary and destructive buttons step to 600 — the only weight bump in the system,
  and it is what makes a filled action read as the one thing on the row you are meant to
  press.
- **Label** (500, 0.75rem, Graphite): field labels, stat-card captions, metadata.
- **Amount** (Geist, 600, 0.875rem, tabular): the currency figure in a row, table cell, or
  list.
- **Figure** (display face, 600, 1.4375rem → 3.75rem, tabular, -0.02em to -0.035em): the
  one number a surface exists to show — the net-position hero, a stat tile, a page's
  total-owed or total-invested. One per surface; if a card has two, neither is a Figure.

### Named Rules

**The Tabular Rule.** Any number a user could compare against another number vertically
uses tabular figures (`tabular-nums`). Currency amounts, balances, percentages, and totals
are never proportional. This is already true in 37 files; it is not optional in new ones.

**The Two-Weight Rule.** Hierarchy comes from size and color, not from weight variety. 400
for prose, 500 for interactive and label text, 600 for headings and figures. Reaching for
300 or 700 means the size scale is being under-used. The mobile count circles, at 9–9.5px,
are the only 700 in the app.

## Layout

A sidebar-plus-column system, not a centered container: the rail is a fixed 15.5rem and
the content column caps at 77.5rem beside it, so the measure never outruns the rail. The
sign-in screens split in two at `lg`: a 22.5rem form column on the left and the Forest
panel on the right, which disappears below that. Gutters run 1rem rising to 2rem at `lg`.
Nothing goes edge-to-edge.

Vertical rhythm runs on a 4px base with a strong preference for three steps: 0.5rem
between related controls, 1rem between grouped blocks, 1.5rem or slightly more between
sections. Card interiors are a uniform 1.5rem, compressing to 1.25rem below `sm`.

The dashboard is a stacked sequence of bands rather than a true grid: the net-position
hero and its three stat tiles, the first-run setup card until it is completed, a two-up
row pairing what is late with what is next, then full-width recent activity, projected
income, budgets, net worth, clients and goals. Breakpoints are Tailwind defaults (640 /
768 / 1024 / 1280 / 1536); the meaningful shifts are `sm` (padding and type step up) and
`lg` (the tab bar becomes the sidebar and the two-up rows split). The page header has one
of its own, moving its controls beside the title at 860px.

Control heights encode intent: 2.25rem compact, 2.375rem default, **2.75rem for inputs and
entry buttons**, 3rem for the amount field in the transaction form. Select triggers are
2.5rem.

### Named Rules

**The Thumb Row Rule.** Every control on a transaction-entry path — quick add, the
transaction form, onboarding — is 2.75rem tall, not the 2.375rem default. Entry happens
one-handed on a phone, and the record's accuracy depends on entry never being fiddly.

> **Not there yet.** Inputs, submit buttons and the amount field meet this. In the
> transaction form and onboarding, select triggers and the type control are 2.5rem, and
> the category shortcuts are 2rem.

**The Two-Up Ceiling Rule.** Dashboard *panels* go at most two across — a panel being
anything with a heading and its own internal structure. A third column shrinks financial
figures below comfortable reading size and has never earned its place.

Stat *tiles* are not panels and go up to three: a label and one figure survive a narrow
column where a table or a list does not. On the dashboard that covers the hero's tiles and
the projected-income, budget and goal rows. Net worth, and the stat rows on detail pages
and the calendar, run to four.

## Elevation & Depth

This system is flat by conviction. Cards carry **no shadow at all** and rely on a
70%-opacity hairline border plus the value step against the ground to read as raised —
lighter than the page in dark, white against paper in light. Depth is tonal, not cast.

Real shadow is reserved for things that genuinely float above the page. Dialogs bring a
scrim with them and the tab bar a blur; menus, toasts and the mobile Add button rely on
the shadow and their own edge.

### Shadow Vocabulary

- **Toast** (`box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.05), 0 4px 6px -4px rgb(0 0 0 /
  0.05)`): toasts. The workspace menu and the confirm dialog use the same shape at `0.1`.
- **Menu** (`box-shadow: 0 20px 25px -5px rgb(0 0 0 / 0.05), 0 8px 10px -6px rgb(0 0 0 /
  0.05)`): dropdown menus and select lists.
- **Modal** (`box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.1)`): dialogs, paired with a
  60%-black overlay and an 8px backdrop blur. The confirm dialog's overlay is 80% black
  with no blur.
- **Floating bar** (`box-shadow: 0 14px 34px rgb(0 0 0 / 0.2)`, deepening to `0.55` in
  dark): the mobile tab bar, which genuinely floats over scrolling content. The only
  tier that changes value between themes — it has to read against both grounds.
- **Add button** (`box-shadow: 0 10px 24px rgb(0 0 0 / 0.35)`): the round mobile Add
  button above the tab bar.

Buttons elsewhere carry no shadow in any variant.

### Named Rules

**The Hairline Rule.** Separation is a border, not a shadow. When two surfaces need to be
distinguished, reach for `border-border/60` or a tonal step before reaching for elevation.

**The Float-Or-Flat Rule.** An element either sits on the page (flat, hairline, tonal) or
floats above it (modal/transient shadow, plus scrim or blur). There is no middle tier, and
hover does not promote a surface between the two.

## Shapes

Rectangles with softened corners, and the softening scales with the surface. Small
interactive things are crisp; large containers are generous. Full circles are kept for
small round things: avatars, status dots, count badges, switches, and the mobile Add
button.

- **Controls** (`0.625rem`–`0.6875rem` — buttons and inputs; nav items and compact buttons
  sit at `0.625rem`, mobile tab slots at `0.8125rem`)
- **Overlays** (`0.75rem` — menus, select lists, toasts; `1rem` for dialogs, which sit at
  the bottom of the screen with only their top corners rounded below `sm`)
- **Tiles** (`0.5625rem`–`1rem` — semantic type tiles, icon containers, stat tiles)
- **Surfaces** (`1.125rem` — cards and the mobile tab bar)
- **Heroes** (`1.25rem` — the net-position and total-owed slabs)
- **Placeholders** (`0.375rem` — skeletons)
- **Pills** (`9999px` — progress bars and their fills, status tags, category shortcuts)

Select triggers, text areas, menu items and the confirm dialog are at `0.5rem`, a scaffold
default that is on no step of this scale.

The scale grew a step in the 2026 redesign: with a hero slab above the cards, cards had
to sit between the hero and the tiles inside them, so surfaces moved 16px → 18px and the
hero took 20px.

Borders are 1px and mostly translucent: `/60` on the rows inside a surface and on dialogs,
`/70` on cards and the sidebar rail. Full-opacity strokes mark things you operate — form
fields, outline buttons, the workspace switcher — where the edge has to be findable. A
dashed stroke marks the receipt drop zone (at 2px) and a few empty lists. There are no
double borders and no decorative dividers where whitespace would do.

### Named Rules

**The Radius-Scales-With-Surface Rule.** Corner softening scales with the surface:
~11px for things you click, ~16px for things that hold an icon or a single figure, 18px
for things that hold content, 20px for a hero slab. A hero-radius button or a
control-radius card is out of system. The exact steps are in Shapes; this rule is the
ordering they must keep.

> **Stray token.** `--radius: 0.75rem` is declared in `@theme`. The stepped `rounded-*`
> utilities ignore it and resolve to Tailwind's own defaults, but the bare `rounded` class
> reads it, so the few places that use `rounded` get 0.75rem rather than Tailwind's
> 0.25rem. Do not "fix" a component by pointing it at `--radius`.

## Components

### Buttons

Modest, confident, and physically responsive — a 200ms transition on everything plus a
`scale(0.98)` press that makes the whole app feel connected to the finger.

- **Shape:** softened corners (`0.6875rem`), default height 2.375rem, 0.9375rem
  horizontal padding, 0.8125rem text. Weight follows Hierarchy: 500, stepping to 600 on
  filled primary and destructive only.
- **Primary:** Contrast Slab fill (cream on near-black, ink on paper), no shadow; hover
  drops the button to 90% opacity.
- **Outline:** Card White fill with a full-opacity hairline; hover darkens the border and
  fills with Wash. The default choice for secondary actions across the dashboard.
- **Ghost:** no border, no fill; hover fills with Wash. Icon buttons and navigation
  actions.
- **Secondary and link:** a Wash fill, and underlined-on-hover Ink text. Both are rare.
- **Destructive:** a red fill (`{colors.destructive}`), white text — used for irreversible
  actions only. Financial *outflow* uses Outflow Rose as a tint, which is a different
  thing; do not conflate them.
- **Focus:** a 2px Mint ring with a 2px background-colored offset, so the ring floats
  clear of the button edge.
- **Sizes:** 2.25rem compact, 2.375rem default, 2.75rem large / entry paths. A 3rem size
  is defined and unused.

### Cards / Containers

- **Corner Style:** generous (`1.125rem`).
- **Background:** pure Card White over the Paper ground; in dark mode, one step lighter
  than the page.
- **Shadow Strategy:** flat at rest — the card carries no shadow at all. See Elevation.
- **Border:** 1px hairline at 70% opacity. This, not a shadow, is what defines the card.
- **Internal Padding:** 1.5rem uniform, 1.25rem below `sm`. Stat tiles sit tighter, around
  1.125rem, since they hold one figure rather than a composition.
- **Header:** title and an optional semantic icon on one row, 0.375rem gap to the
  description beneath.

### Inputs / Fields

Quiet at rest and unmistakable in focus, with a hover state that exists purely to confirm
the field is live.

- **Style:** 1px `border-input` stroke over the Sunken ground, 0.6875rem radius,
  2.75rem tall, 0.875rem horizontal padding, 0.875rem text. Sunken rather than Paper: a
  field reads as a hole in the card, not a tile on it.
- **Hover:** border darkens to 20%-opacity Ink.
- **Focus:** border becomes Mint and a 2px 25%-opacity Mint ring appears outside it — a
  soft halo rather than the hard offset ring buttons use.
- **Disabled:** 50% opacity, `not-allowed` cursor.
- **Labels:** 0.75rem, weight 500, Graphite, 0.375rem above the field.
- **Select triggers** share the stroke and hover but not the shape: 2.5rem tall, 0.5rem
  radius, on the page ground rather than Sunken, with a 20% focus ring and a Graphite
  chevron at the right edge. **Text areas** sit on the page ground at 0.5rem too.

### Panel Primitives

Shapes that repeat across pages live in `components/dashboard/panel.tsx`, extracted after
seven files carried their own copies.

- **Stat tile:** a label over one figure, at the tile radius. The figure is 1.625rem in
  the display face, in a money token when it is classified and Ink when it is not, with an
  optional note beneath.
- **Section heading:** a heading outside a card, set exactly like a card title, with an
  optional Graphite aside on the right.
- **Empty state:** a 2.75rem Wash square holding a Graphite icon, a weight-500 title, and
  an optional line and action.
- **Navigable figure:** a figure that opens the page it summarises. It adds nothing at
  rest; hover brings a Wash fill and focus the Mint ring.

### Navigation

A grouped left sidebar at `lg` and up, a floating tab bar below it. A flat bar gave every
page equal weight and read as clutter; two named groups turn up to fourteen destinations into two
short lists.

- **Sidebar:** 15.5rem wide, sticky full-height, closed by a 70%-opacity hairline on the
  right. Stacks logo → workspace switcher → grouped nav → settings + account footer, and
  scrolls as one piece when the window is short.
- **Groups:** *Money in & out* (Transactions, Outgoings, Calendar, Notifications, Clients,
  Projects, Giving, Reports, VAT) and *Balance sheet* (Accounts, Debts, Loans given,
  Investments). Clients reads *People* in a personal workspace, Projects is listed only in
  a business one, and VAT only where it is turned on. Overview sits above both, ungrouped;
  Settings sits in the footer. Group headings are 0.65625rem weight-600 uppercase at
  0.09em tracking, Graphite.
- **Items:** 2.5rem tall, 0.84375rem weight-500 with a 1rem leading icon; Graphite at
  rest, Ink over a Wash fill when active. Active state is a filled pill, never an
  underline, and carries `aria-current="page"` on the page itself.
- **Counts:** Outgoings shows how many payments are due or overdue and Notifications how
  many are unread, each a small Obligation Amber badge at the right of the item.
- **Mobile:** the sidebar is replaced by a compact top row (logo, workspace,
  notifications, search, theme, account), a round Add button above the bottom right
  corner, and a floating five-slot tab bar pinned to the bottom — Overview, Activity,
  Outgoings, Reports, and **More**. More opens a menu upward with every other destination,
  under the sidebar's own group headings, then Settings. The slot takes the active fill
  when the open page lives inside it. It is four links and a menu because five is the most
  a thumb row holds legibly.
- **Page header:** each main page opens with a kicker (uppercase Graphite) above the
  `<h1>`: the sidebar group on most pages, the workspace name on Overview, *Giving* on
  Giving and *Account* on Settings. The kicker answers "where am I", which is what lets
  the title stay short and large.

### Transaction Type Tile *(signature)*

The system's most characteristic element and its semantic backbone: a rounded square
holding a directional arrow, tinted by money type. Income gets a rising trend line on
`bg-income-surface`; expense a down-right arrow on `bg-expense-surface`; giving an
up-right arrow on `bg-giving-surface`. The glyph is the matching `text-*` token. In dark
the surfaces are 12% tints of whatever sits beneath; in light they are solid pale fills.

It appears in the rows of the transaction list. Recent activity on the dashboard uses a
small dot in the money colour instead, with the type named in words beneath. Budget tiles
dropped it in the 2026 redesign — a budget is a category, not a movement, so the
directional arrow was claiming a direction it did not have. The type control in the
transaction form now shares the job of being where a user learns the colour language, with
words rather than glyphs. The tile always pairs color with a distinct glyph — that pairing
is the accessibility contract, not a nicety.

### Overlay Motion

Most things that float enter and leave the same way: a fade paired with a 95% scale and a
directional slide. Dialogs take 200ms; menus and toasts run at the 150ms default. Toasts
do not scale, and travel the full edge distance because they arrive unrequested and need
to be noticed.

- **Dialogs:** at `sm` and up, fade with `zoom-in-95` while sliding in from above and to
  the left by about half their own size, and leave the same way. Below `sm` they sit at
  the bottom of the screen and only fade. The overlay fades independently behind them.
- **Dropdowns and selects:** fade with `zoom-in-95` plus an 8px slide from whichever side
  the menu is anchored to, so the panel appears to grow out of its trigger.
- **Toasts:** slide the full distance from the top on mobile and from the bottom at `sm`
  and up, exit to the right, and fade to 80% rather than to zero — a swipe-dismissed toast
  should look thrown, not deleted.

The grammar is supplied by `tw-animate-css`, imported at the top of `app/globals.css`.
(The Tailwind v3 plugin these classes originally came from, `tailwindcss-animate`, was
only registered in a JS config Tailwind v4 never loaded, so every one of these classes
emitted nothing and overlays popped instantly. Verified working since the swap.) The
global `prefers-reduced-motion` block flattens all of it to 0.01ms.

### Net Position Hero *(signature)*

The dashboard opens on one figure, not a row of four. A `{rounded.hero}` slab in Forest,
or Ember with a *Deficit* tag when more went out than came in, carries the net position at
up to 3.75rem in the display face, a single sentence naming the surplus or deficit, and a
spent/given/kept bar splitting income three ways. Three stat tiles sit beside it — Income,
Expenses, Giving — each a Graphite 0.75rem label over a weight-600 tabular figure in the
token of what it measures. Income and Expenses open the matching transactions; Giving
opens the giving page. When totals fail to load the hero says so rather than showing zero.

The hero is what replaced the old four-across stat row: ten equal-weight cards gave
nothing priority, and one large figure with three supporting tiles sets the colour
language for everything below while answering "how did I do" before anything is read.

### Budget Progress Bar *(signature)*

A `9999px`-radius track in `{colors.track}` with a fill that animates over 500ms — the
slowest transition in the system, shared by almost every progress bar. Fill colour shifts
by utilisation: Outflow Rose at 100% of the limit, Obligation Amber from 80%, and
**neutral ink on track** — never green, because staying under budget is not giving. A
giving budget on the dashboard is the exception that proves it: its fill is Giving Green
at any level, because there the bar is measuring giving.

That colour shift makes it the one component at genuine risk of communicating by colour
alone, so two things are required rather than decorative: the percentage label beside it,
and the remaining-or-over figure named in words beneath. The budget cards in Settings
leave the percentage out and add an *Over* or *Near limit* tag instead. The track carries
`role="progressbar"` with `aria-valuenow` so the value is available without sight of it.

## Do's and Don'ts

### Do:

- **Do** put new tokens in the `@theme` block of `app/globals.css`, and add the matching
  `.dark` override in the same commit. That block is the only live source of truth.
- **Do** colour money with its token (`text-giving`, `bg-expense-surface`), per the
  Token-Or-Nothing Rule. The token is contrast-checked and theme-aware; a palette step is
  neither.
- **Do** keep `@custom-variant dark (&:where(.dark, .dark *))` at the top of
  `globals.css`. Tailwind v4 otherwise compiles every `dark:` utility into
  `@media (prefers-color-scheme: dark)`, which silently ignores the in-app theme toggle.
- **Do** pair every semantic color with a glyph, a label, or a sign. Financial state is
  never conveyed by hue alone (WCAG 1.4.1). Every budget bar, status badge, and net-worth
  figure states its condition in words as well as colour.
- **Do** use `tabular-nums` on every currency figure, percentage, and total.
- **Do** size transaction-entry controls at 2.75rem, per the Thumb Row Rule.
- **Do** reach for the shapes in `components/dashboard/panel.tsx` before writing another
  stat tile, section heading or empty state.
- **Do** separate surfaces with a translucent hairline (`border-border/50`) before
  considering a shadow.
- **Do** keep the semantic four bound to their meanings in charts and exports, not just in
  the UI. Multi-series charts use one token per money type; single-type breakdowns use a
  tonal ramp of that same type.

### Don't:

- **Don't** reintroduce a `tailwind.config.{js,ts}`. This project is CSS-first Tailwind
  v4: there is no `@config` directive, so a JS config would never load. The previous one
  was deleted for exactly this reason — it had been silently inert, and its
  `hsl(var(--border))` values pointed at variables that never existed.
- **Don't** reference `--radius`, or use the bare `rounded` class that reads it; corner
  values come from the Shapes scale above.
- **Don't** apply Sika Mint to a number, badge, or chart series. See the Mint-Is-Chrome
  Rule and the tension recorded beneath it.
- **Don't** write `text-rose-600 dark:text-rose-400` for a money type. That pair is what
  the tokens replaced; half of its occurrences had lost their dark half.
- **Don't** use Giving Green as a generic "positive" or "up" color. Gains, repayments,
  paid bills and under-budget states are neutral ink.
- **Don't** set prose, labels, controls, or table body text in the display face, and
  don't add a third family, a third text weight beyond 400/500/600, or a monospace face
  for figures — tabular numerals already solve alignment.
- **Don't** add `@import url(...)` for fonts or any other remote asset in `globals.css`.
  Every external request contradicts the product's zero-third-party default. A Google
  Fonts import lived here and was removed; self-host through `next/font` instead.
- **Don't** add shadow tiers between flat and floating, and don't promote a card on hover.
  Hover changes fill or border, never elevation.
- **Don't** reach for gradients, glassmorphism, neon accents, confetti, streak counters,
  mascots, or emoji as interface elements. The rejected references are the crypto terminal
  and the gamified budgeting app.
- **Don't** exceed two dashboard panels across.
- **Don't** rebuild interactive primitives by hand. Radix supplies the semantics; restyle
  the existing wrapper in `components/ui/` instead.
