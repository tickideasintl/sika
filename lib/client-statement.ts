import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import {
  addsVatToCost,
  clientBalance,
  NO_REBILL_VAT,
  type RebillMode,
  type RebillVat,
} from "./rebill";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ClientStatementService {
  name: string;
  amount: number;
  dayOfMonth: number;
  rebillMode: RebillMode;
  /** With VAT. Null when nothing is billed for it, or when the bill waits for the payment. */
  expectedPerCycle: number | null;
  vat?: RebillVat;
}

export interface ClientStatementRawEntry {
  id: string;
  /** Calendar date YYYY-MM-DD */
  date: string;
  description: string;
  category: string | null;
  kind: "recurring_charge" | "tagged_expense" | "credit_note" | "payment" | "refund";
  /** Actual cash paid out on the person's behalf (0 for payments). */
  fronted: number;
  /** Recoverable amount expected from the person (0 for payments / bundled). */
  charge: number;
  /** VAT inside the charge or the credit. Zero when none was chosen, and null when nobody has chosen. */
  vat?: number | null;
  /** What a credit note takes off the charges. */
  credit?: number;
  /** Amount received from the person (0 for charges). */
  payment: number;
  /** What was paid back to them for a credit note, as far as the credit came off the charges here. */
  refund?: number;
  note?: string | null;
}

export interface ClientStatementRow extends ClientStatementRawEntry {
  credit: number;
  refund: number;
  runningBalance: number;
}

export interface BuildClientStatementInput {
  client: {
    name: string;
    contactEmail: string | null;
    notes: string | null;
  };
  workspaceName: string;
  currency: string;
  /** Says on the statement that it is not a VAT invoice. */
  vatOn?: boolean;
  /** YYYY-MM-DD */
  generatedAt: string;
  /** Optional inclusive YYYY-MM-DD start date. */
  from?: string | null;
  /** Optional inclusive YYYY-MM-DD end date. */
  to?: string | null;
  services: ClientStatementService[];
  entries: ClientStatementRawEntry[];
}

export interface ClientStatement {
  client: BuildClientStatementInput["client"];
  workspaceName: string;
  currency: string;
  vatOn: boolean;
  generatedAt: string;
  from: string | null;
  to: string | null;
  services: ClientStatementService[];
  openingBalance: number;
  rows: ClientStatementRow[];
  totalFronted: number;
  totalExpected: number;
  /** The VAT known to be in `totalExpected`. */
  totalVat: number;
  /** What credit notes took off the charges, and the VAT known to be in that. */
  totalCredited: number;
  totalCreditedVat: number;
  totalReceived: number;
  /** What was paid back for those credit notes. */
  totalRefunded: number;
  closingBalance: number;
  outstanding: number;
  credit: number;
  /** The part of `credit` that credit notes leave you owing them. */
  owedBack: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const KIND_ORDER: Record<ClientStatementRawEntry["kind"], number> = {
  recurring_charge: 0,
  tagged_expense: 1,
  credit_note: 2,
  payment: 3,
  refund: 4,
};

function sumEntries(entries: readonly ClientStatementRawEntry[]) {
  const sum = (value: (entry: ClientStatementRawEntry) => number) =>
    entries.reduce((total, entry) => round2(total + round2(value(entry))), 0);
  return {
    fronted: sum(({ fronted }) => fronted),
    expected: sum(({ charge }) => charge),
    vat: sum(({ vat, credit }) => (credit ? 0 : vat ?? 0)),
    credited: sum(({ credit }) => credit ?? 0),
    creditedVat: sum(({ vat, credit }) => (credit ? vat ?? 0 : 0)),
    received: sum(({ payment }) => payment),
    refunded: sum(({ refund }) => refund ?? 0),
  };
}

export function buildClientStatement(input: BuildClientStatementInput): ClientStatement {
  const from = input.from ?? null;
  const to = input.to ?? null;

  const sorted = [...input.entries].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (KIND_ORDER[a.kind] !== KIND_ORDER[b.kind]) {
      return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    }
    return a.id.localeCompare(b.id);
  });

  const before: ClientStatementRawEntry[] = [];
  const inRange: ClientStatementRawEntry[] = [];
  for (const entry of sorted) {
    if (from && entry.date < from) before.push(entry);
    else if (!to || entry.date <= to) inRange.push(entry);
  }

  const opening = sumEntries(before);
  const openingBalance = clientBalance(opening).balance;
  let running = openingBalance;
  const rows: ClientStatementRow[] = inRange.map((entry) => {
    const [fronted, charge, credit, payment, refund] = [
      entry.fronted, entry.charge, entry.credit ?? 0, entry.payment, entry.refund ?? 0,
    ].map(round2);
    running = round2(running + charge - credit - payment + refund);
    return { ...entry, fronted, charge, credit, payment, refund, runningBalance: running };
  });

  const total = sumEntries(inRange);
  // Everything up to the last day, because a credit note can come before the period.
  const closing = clientBalance({
    expected: opening.expected + total.expected,
    credited: opening.credited + total.credited,
    refunded: opening.refunded + total.refunded,
    received: opening.received + total.received,
  });

  return {
    client: input.client,
    workspaceName: input.workspaceName,
    currency: input.currency,
    vatOn: input.vatOn ?? false,
    generatedAt: input.generatedAt,
    from,
    to,
    services: input.services,
    openingBalance,
    rows,
    totalFronted: total.fronted,
    totalExpected: total.expected,
    totalVat: total.vat,
    totalCredited: total.credited,
    totalCreditedVat: total.creditedVat,
    totalReceived: total.received,
    totalRefunded: total.refunded,
    closingBalance: closing.balance,
    outstanding: closing.outstanding,
    credit: closing.paidAhead,
    owedBack: closing.owedBack,
  };
}

/**
 * Standard PDF Type-1 Helvetica uses WinAnsi encoding. Map common non-WinAnsi
 * currency/punctuation characters and strip any unsupported code points so PDF
 * generation never fails on user-entered text or non-Western currency symbols.
 */
const WINANSI_REPLACEMENTS: Record<string, string> = {
  "\u20A6": "NGN ", // ₦
  "\u20B9": "INR ", // ₹
  "\u20B5": "GHS ", // ₵
  "\u20A9": "KRW ", // ₩
  "\u20BD": "RUB ", // ₽
  "\u20BA": "TRY ", // ₺
  "\u20AB": "VND ", // ₫
  "\u20B1": "PHP ", // ₱
  "\u00A0": " ", // non-breaking space
  "\u202F": " ", // narrow no-break space
  "\u2212": "-", // minus sign
  "\u2010": "-", // hyphen
  "\u2011": "-", // non-breaking hyphen
  "\u2012": "-", // figure dash
};

// Characters representable in WinAnsi (CP1252) outside ASCII printable range.
const WINANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030,
  0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022,
  0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

export function sanitizePdfText(value: string): string {
  let out = "";
  for (const ch of value) {
    const mapped = WINANSI_REPLACEMENTS[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff) || WINANSI_EXTRAS.has(code)) {
      out += ch;
    } else if (ch === "\n" || ch === "\r" || ch === "\t") {
      out += " ";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

export function formatStatementCurrency(amount: number, currency: string): string {
  try {
    const formatted = new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
    return sanitizePdfText(formatted);
  } catch {
    return sanitizePdfText(`${currency} ${amount.toFixed(2)}`);
  }
}

const MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export function formatStatementDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return sanitizePdfText(isoDate);
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const month = MONTH_NAMES[monthIdx];
  if (!month) return sanitizePdfText(isoDate);
  return `${String(day).padStart(2, "0")} ${month} ${year}`;
}

export function formatBillingDay(dayOfMonth: number): string {
  const day = Math.trunc(dayOfMonth);
  if (!Number.isFinite(day) || day < 1 || day > 31) return "-";
  const mod100 = day % 100;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : day % 10 === 1
        ? "st"
        : day % 10 === 2
          ? "nd"
          : day % 10 === 3
            ? "rd"
            : "th";
  return `${day}${suffix} of month`;
}

export function buildStatementFilename(clientName: string, generatedAt: string): string {
  const slug = clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const safeSlug = slug || "person";
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(generatedAt) ? generatedAt : "statement";
  return `${safeSlug}-statement-${safeDate}.pdf`;
}

// ─── PDF Renderer ────────────────────────────────────────────────────────────

const PAGE_WIDTH = 595.28; // A4 portrait
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 42;
const MARGIN_TOP = 44;
const MARGIN_BOTTOM = 46;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const COLOR_INK = rgb(0.09, 0.1, 0.12);
const COLOR_MUTED = rgb(0.43, 0.45, 0.5);
const COLOR_BORDER = rgb(0.87, 0.88, 0.9);
const COLOR_SURFACE = rgb(0.97, 0.97, 0.98);
const COLOR_STRIPE = rgb(0.985, 0.985, 0.99);
const COLOR_PAYMENT_TINT = rgb(0.95, 0.975, 1);
const COLOR_ACCENT = rgb(0.11, 0.16, 0.24);
const COLOR_EXPENSE = rgb(0.75, 0.16, 0.26);
const COLOR_INCOME = rgb(0.11, 0.36, 0.78);
const COLOR_OBLIGATION = rgb(0.76, 0.4, 0.04);
const COLOR_CREDIT = rgb(0.08, 0.5, 0.32);

function truncateToWidth(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const safe = sanitizePdfText(text);
  if (font.widthOfTextAtSize(safe, size) <= maxWidth) return safe;
  const ellipsis = "...";
  const ellipsisWidth = font.widthOfTextAtSize(ellipsis, size);
  let low = 0;
  let high = safe.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const slice = safe.slice(0, mid);
    if (font.widthOfTextAtSize(slice, size) + ellipsisWidth <= maxWidth) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return `${safe.slice(0, low).trimEnd()}${ellipsis}`;
}

function drawRightAligned(
  page: PDFPage,
  text: string,
  rightX: number,
  y: number,
  font: PDFFont,
  size: number,
  color = COLOR_INK,
) {
  const safe = sanitizePdfText(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: rightX - width, y, font, size, color });
}

function rebillModeLabel(mode: RebillMode): string {
  switch (mode) {
    case "at_cost":
      return "At cost";
    case "fixed":
      return "Fixed";
    case "bundled":
      return "Bundled";
    case "none":
      return "Own cost";
  }
}

/** The terms with VAT, and only the terms where nobody has chosen. */
function serviceTerms({ rebillMode, vat = NO_REBILL_VAT }: ClientStatementService): string {
  const terms = rebillModeLabel(rebillMode);
  if (vat.vatMode === null || vat.vatMode === "none") return terms;
  return rebillMode === "at_cost" ? `${terms} + VAT` : `${terms} inc. VAT`;
}

export async function renderClientStatementPdf(
  statement: ClientStatement,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizePdfText(`Statement - ${statement.client.name}`));
  pdfDoc.setCreator("Sika");
  pdfDoc.setProducer("Sika");

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pages: PDFPage[] = [];
  let page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let cursorY = PAGE_HEIGHT - MARGIN_TOP;

  const fmt = (amount: number) => formatStatementCurrency(amount, statement.currency);

  const addPage = () => {
    page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    cursorY = PAGE_HEIGHT - MARGIN_TOP;
  };

  // ─── Top accent bar & header ────────────────────────────────────────────────
  page.drawRectangle({
    x: 0,
    y: PAGE_HEIGHT - 6,
    width: PAGE_WIDTH,
    height: 6,
    color: COLOR_ACCENT,
  });

  page.drawText("STATEMENT OF ACCOUNT", {
    x: MARGIN_X,
    y: cursorY,
    font: fontBold,
    size: 8.5,
    color: COLOR_MUTED,
  });

  const periodLabel =
    statement.from && statement.to
      ? `${formatStatementDate(statement.from)} - ${formatStatementDate(statement.to)}`
      : statement.from
        ? `From ${formatStatementDate(statement.from)}`
        : statement.to
          ? `Up to ${formatStatementDate(statement.to)}`
          : "All recorded history";

  drawRightAligned(
    page,
    `Statement date: ${formatStatementDate(statement.generatedAt)}`,
    PAGE_WIDTH - MARGIN_X,
    cursorY,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );

  cursorY -= 22;
  const clientNameText = truncateToWidth(
    statement.client.name,
    fontBold,
    20,
    CONTENT_WIDTH * 0.62,
  );
  page.drawText(clientNameText, {
    x: MARGIN_X,
    y: cursorY,
    font: fontBold,
    size: 20,
    color: COLOR_INK,
  });

  drawRightAligned(
    page,
    `Period: ${periodLabel}`,
    PAGE_WIDTH - MARGIN_X,
    cursorY + 6,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );
  drawRightAligned(
    page,
    `Workspace: ${statement.workspaceName}`,
    PAGE_WIDTH - MARGIN_X,
    cursorY - 7,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );

  cursorY -= 16;
  if (statement.client.contactEmail) {
    page.drawText(sanitizePdfText(statement.client.contactEmail), {
      x: MARGIN_X,
      y: cursorY,
      font: fontRegular,
      size: 9.5,
      color: COLOR_MUTED,
    });
    cursorY -= 14;
  }

  if (statement.vatOn) {
    page.drawText("This is a statement of account, not a VAT invoice.", {
      x: MARGIN_X,
      y: cursorY,
      font: fontRegular,
      size: 9.5,
      color: COLOR_INK,
    });
    cursorY -= 14;
  }

  cursorY -= 8;

  // ─── Summary cards (3 columns) ──────────────────────────────────────────────
  const cardGap = 10;
  const cardWidth = (CONTENT_WIDTH - cardGap * 2) / 3;
  const cardHeight = 62;
  const cardY = cursorY - cardHeight;

  // Someone can also be paid ahead for other work, which is not money to pay back.
  const allOwedBack = statement.owedBack > 0 && statement.owedBack === statement.credit;
  const balanceLabel =
    statement.outstanding > 0
      ? "OUTSTANDING BALANCE"
      : allOwedBack
        ? "WE OWE YOU"
        : statement.credit > 0
          ? "CREDIT BALANCE"
          : "BALANCE";
  const balanceValue =
    statement.outstanding > 0
      ? fmt(statement.outstanding)
      : statement.credit > 0
        ? fmt(statement.credit)
        : fmt(0);
  const balanceColor =
    statement.outstanding > 0
      ? COLOR_OBLIGATION
      : statement.credit > 0
        ? COLOR_CREDIT
        : COLOR_INK;

  const paymentRows = statement.rows.filter((r) => r.payment > 0);
  const showVat = statement.totalVat > 0 || statement.totalCreditedVat > 0;
  const hasCredits = statement.totalCredited > 0;
  const hasRefunds = statement.totalRefunded > 0;
  // Credit notes come off the charges and refunds off the payments, so each column adds up.
  const netCharged = round2(statement.totalExpected - statement.totalCredited);
  const netVat = round2(statement.totalVat - statement.totalCreditedVat);
  const netReceived = round2(statement.totalReceived - statement.totalRefunded);
  const hasFixedOrBundled =
    showVat ||
    hasCredits ||
    hasRefunds ||
    statement.totalFronted !== statement.totalExpected ||
    statement.rows.some((r) => r.charge !== r.fronted) ||
    statement.services.some((s) => s.rebillMode === "fixed" || s.rebillMode === "bundled");
  const cards = [
    {
      label: hasCredits
        ? "CHARGED LESS CREDIT NOTES"
        : hasFixedOrBundled ? "TOTAL CHARGED (EXPECTED)" : "TOTAL PAID OUT",
      value: fmt(netCharged),
      note: hasCredits
        ? `${fmt(statement.totalExpected)} less ${fmt(statement.totalCredited)}${showVat ? `, with ${fmt(netVat)} VAT` : ""}`
        : showVat
          ? `Includes ${fmt(statement.totalVat)} VAT`
          : statement.totalFronted !== statement.totalExpected
            ? `Paid out: ${fmt(statement.totalFronted)}`
            : statement.openingBalance !== 0
              ? `Opening bal: ${fmt(statement.openingBalance)}`
              : "Recoverable costs",
      color: COLOR_EXPENSE,
    },
    {
      label: hasRefunds ? "RECEIVED LESS REFUNDS" : "TOTAL RECEIVED",
      value: fmt(netReceived),
      note: hasRefunds
        ? `${fmt(statement.totalReceived)} less ${fmt(statement.totalRefunded)} of refunds`
        : `${paymentRows.length} payment${paymentRows.length === 1 ? "" : "s"} received`,
      color: COLOR_INCOME,
    },
    {
      label: balanceLabel,
      value: balanceValue,
      note:
        statement.outstanding > 0
          ? "Amount still to be repaid"
          : allOwedBack
            ? "Paid ahead, after credit notes"
            : statement.owedBack > 0
              ? `${fmt(statement.owedBack)} of it from credit notes`
              : statement.credit > 0
                ? "Paid ahead of charges"
                : "All charges reconciled",
      color: balanceColor,
    },
  ];

  cards.forEach((card, index) => {
    const x = MARGIN_X + index * (cardWidth + cardGap);
    page.drawRectangle({
      x,
      y: cardY,
      width: cardWidth,
      height: cardHeight,
      color: COLOR_SURFACE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.75,
    });
    page.drawText(card.label, {
      x: x + 12,
      y: cardY + cardHeight - 16,
      font: fontBold,
      size: 7.5,
      color: COLOR_MUTED,
    });
    page.drawText(truncateToWidth(card.value, fontBold, 16, cardWidth - 24), {
      x: x + 12,
      y: cardY + 24,
      font: fontBold,
      size: 16,
      color: card.color,
    });
    page.drawText(truncateToWidth(card.note, fontRegular, 8, cardWidth - 24), {
      x: x + 12,
      y: cardY + 10,
      font: fontRegular,
      size: 8,
      color: COLOR_MUTED,
    });
  });

  cursorY = cardY - 22;

  // ─── Recurring services section ─────────────────────────────────────────────
  if (statement.services.length > 0) {
    page.drawText("RECURRING SERVICES CARRIED", {
      x: MARGIN_X,
      y: cursorY,
      font: fontBold,
      size: 8.5,
      color: COLOR_MUTED,
    });
    cursorY -= 14;

    const serviceRowHeight = 19;
    const headerHeight = 20;

    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - headerHeight,
      width: CONTENT_WIDTH,
      height: headerHeight,
      color: COLOR_SURFACE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.5,
    });
    page.drawText("Service", {
      x: MARGIN_X + 8,
      y: cursorY - 13,
      font: fontBold,
      size: 8,
      color: COLOR_MUTED,
    });
    page.drawText("Terms", {
      x: MARGIN_X + 245,
      y: cursorY - 13,
      font: fontBold,
      size: 8,
      color: COLOR_MUTED,
    });
    page.drawText("Billing day", {
      x: MARGIN_X + 325,
      y: cursorY - 13,
      font: fontBold,
      size: 8,
      color: COLOR_MUTED,
    });
    drawRightAligned(
      page,
      "Monthly",
      PAGE_WIDTH - MARGIN_X - 8,
      cursorY - 13,
      fontBold,
      8,
      COLOR_MUTED,
    );
    cursorY -= headerHeight;

    for (const service of statement.services) {
      if (cursorY - serviceRowHeight < MARGIN_BOTTOM + 40) {
        addPage();
      }
      const rowBottom = cursorY - serviceRowHeight;
      page.drawLine({
        start: { x: MARGIN_X, y: rowBottom },
        end: { x: PAGE_WIDTH - MARGIN_X, y: rowBottom },
        thickness: 0.5,
        color: COLOR_BORDER,
      });
      page.drawText(truncateToWidth(service.name, fontRegular, 8.5, 228), {
        x: MARGIN_X + 8,
        y: rowBottom + 6,
        font: fontRegular,
        size: 8.5,
        color: COLOR_INK,
      });
      page.drawText(serviceTerms(service), {
        x: MARGIN_X + 245,
        y: rowBottom + 6,
        font: fontRegular,
        size: 8.5,
        color: COLOR_MUTED,
      });
      page.drawText(formatBillingDay(service.dayOfMonth), {
        x: MARGIN_X + 325,
        y: rowBottom + 6,
        font: fontRegular,
        size: 8.5,
        color: COLOR_MUTED,
      });
      const monthlyValue =
        service.expectedPerCycle !== null ? service.expectedPerCycle : service.amount;
      drawRightAligned(
        page,
        addsVatToCost(service.rebillMode, service.vat ?? NO_REBILL_VAT) ? "Cost + VAT" : fmt(monthlyValue),
        PAGE_WIDTH - MARGIN_X - 8,
        rowBottom + 6,
        fontBold,
        8.5,
        COLOR_INK,
      );
      cursorY = rowBottom;
    }

    cursorY -= 20;
  }

  // ─── Payments received breakdown ────────────────────────────────────────────
  const drawPaymentsHeader = (isContinuation: boolean) => {
    page.drawText(
      isContinuation ? "PAYMENTS RECEIVED (CONTINUED)" : "PAYMENTS RECEIVED",
      {
        x: MARGIN_X,
        y: cursorY,
        font: fontBold,
        size: 8.5,
        color: COLOR_MUTED,
      },
    );
    cursorY -= 14;

    const headerH = 20;
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - headerH,
      width: CONTENT_WIDTH,
      height: headerH,
      color: COLOR_SURFACE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.5,
    });
    page.drawText("Date received", {
      x: MARGIN_X + 8,
      y: cursorY - 13,
      font: fontBold,
      size: 8,
      color: COLOR_MUTED,
    });
    page.drawText("Description / Reference", {
      x: MARGIN_X + 94,
      y: cursorY - 13,
      font: fontBold,
      size: 8,
      color: COLOR_MUTED,
    });
    drawRightAligned(
      page,
      "Amount received",
      PAGE_WIDTH - MARGIN_X - 8,
      cursorY - 13,
      fontBold,
      8,
      COLOR_MUTED,
    );
    cursorY -= headerH;
  };

  if (cursorY < MARGIN_BOTTOM + 75) {
    addPage();
  }
  drawPaymentsHeader(false);

  const paymentRowHeight = 19;
  if (paymentRows.length === 0) {
    const rowBottom = cursorY - 22;
    page.drawLine({
      start: { x: MARGIN_X, y: rowBottom },
      end: { x: PAGE_WIDTH - MARGIN_X, y: rowBottom },
      thickness: 0.5,
      color: COLOR_BORDER,
    });
    page.drawText("No payments received in this period.", {
      x: MARGIN_X + 8,
      y: rowBottom + 7,
      font: fontRegular,
      size: 8.5,
      color: COLOR_MUTED,
    });
    cursorY = rowBottom - 20;
  } else {
    for (const row of paymentRows) {
      if (cursorY - paymentRowHeight < MARGIN_BOTTOM + 40) {
        addPage();
        drawPaymentsHeader(true);
      }
      const rowBottom = cursorY - paymentRowHeight;
      page.drawRectangle({
        x: MARGIN_X,
        y: rowBottom,
        width: CONTENT_WIDTH,
        height: paymentRowHeight,
        color: COLOR_PAYMENT_TINT,
      });
      page.drawLine({
        start: { x: MARGIN_X, y: rowBottom },
        end: { x: PAGE_WIDTH - MARGIN_X, y: rowBottom },
        thickness: 0.4,
        color: COLOR_BORDER,
      });
      page.drawText(formatStatementDate(row.date), {
        x: MARGIN_X + 8,
        y: rowBottom + 6,
        font: fontRegular,
        size: 8.2,
        color: COLOR_INK,
      });
      const paymentDescParts = [row.description];
      if (row.note && row.note !== row.description) {
        paymentDescParts.push(`(${row.note})`);
      }
      page.drawText(
        truncateToWidth(paymentDescParts.join(" "), fontRegular, 8.2, CONTENT_WIDTH - 195),
        {
          x: MARGIN_X + 94,
          y: rowBottom + 6,
          font: fontRegular,
          size: 8.2,
          color: COLOR_INK,
        },
      );
      drawRightAligned(
        page,
        fmt(row.payment),
        PAGE_WIDTH - MARGIN_X - 8,
        rowBottom + 6,
        fontBold,
        8.2,
        COLOR_INCOME,
      );
      cursorY = rowBottom;
    }

    if (cursorY - 21 < MARGIN_BOTTOM + 30) {
      addPage();
    }
    const subtotalBottom = cursorY - 21;
    page.drawRectangle({
      x: MARGIN_X,
      y: subtotalBottom,
      width: CONTENT_WIDTH,
      height: 21,
      color: COLOR_SURFACE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.5,
    });
    page.drawText(
      `Total received (${paymentRows.length} payment${paymentRows.length === 1 ? "" : "s"})`,
      {
        x: MARGIN_X + 94,
        y: subtotalBottom + 6.5,
        font: fontBold,
        size: 8.2,
        color: COLOR_INK,
      },
    );
    drawRightAligned(
      page,
      fmt(statement.totalReceived),
      PAGE_WIDTH - MARGIN_X - 8,
      subtotalBottom + 6.5,
      fontBold,
      8.5,
      COLOR_INCOME,
    );
    cursorY = subtotalBottom - 20;
  }

  // ─── Statement ledger table ─────────────────────────────────────────────────
  const colDateX = MARGIN_X + 8;
  const colDescX = MARGIN_X + 82;
  const colChargeRight = MARGIN_X + (showVat ? 300 : 355);
  const colVatRight = MARGIN_X + 362;
  const colPaidRight = MARGIN_X + 430;
  const colBalRight = PAGE_WIDTH - MARGIN_X - 8;
  const descMaxWidth = colChargeRight - colDescX - 66;

  const drawLedgerHeader = (isContinuation: boolean) => {
    page.drawText(
      isContinuation
        ? "CHRONOLOGICAL LEDGER (CONTINUED)"
        : hasFixedOrBundled
          ? "CHRONOLOGICAL LEDGER (CHARGES & PAYMENTS RECEIVED)"
          : "CHRONOLOGICAL LEDGER (PAYMENTS OUT & RECEIVED)",
      {
        x: MARGIN_X,
        y: cursorY,
        font: fontBold,
        size: 8.5,
        color: COLOR_MUTED,
      },
    );
    cursorY -= 14;

    const h = 21;
    page.drawRectangle({
      x: MARGIN_X,
      y: cursorY - h,
      width: CONTENT_WIDTH,
      height: h,
      color: COLOR_ACCENT,
    });
    const textY = cursorY - 14;
    const white = rgb(1, 1, 1);
    page.drawText("Date", { x: colDateX, y: textY, font: fontBold, size: 8, color: white });
    page.drawText("Description", { x: colDescX, y: textY, font: fontBold, size: 8, color: white });
    drawRightAligned(
      page,
      hasFixedOrBundled ? "Charged" : "Paid out",
      colChargeRight,
      textY,
      fontBold,
      8,
      white,
    );
    if (showVat) drawRightAligned(page, "VAT in it", colVatRight, textY, fontBold, 8, white);
    drawRightAligned(page, "Received", colPaidRight, textY, fontBold, 8, white);
    drawRightAligned(page, "Balance", colBalRight, textY, fontBold, 8, white);
    cursorY -= h;
  };

  if (cursorY < MARGIN_BOTTOM + 90) {
    addPage();
  }
  drawLedgerHeader(false);

  const rowHeight = 20;
  const noteHeight = 10;

  // Optional opening balance row when filtered by start date.
  if (statement.from && statement.openingBalance !== 0) {
    const rowBottom = cursorY - rowHeight;
    page.drawRectangle({
      x: MARGIN_X,
      y: rowBottom,
      width: CONTENT_WIDTH,
      height: rowHeight,
      color: COLOR_SURFACE,
    });
    page.drawText(formatStatementDate(statement.from), {
      x: colDateX,
      y: rowBottom + 6,
      font: fontRegular,
      size: 8.5,
      color: COLOR_MUTED,
    });
    page.drawText("Opening balance brought forward", {
      x: colDescX,
      y: rowBottom + 6,
      font: fontBold,
      size: 8.5,
      color: COLOR_INK,
    });
    drawRightAligned(
      page,
      fmt(statement.openingBalance),
      colBalRight,
      rowBottom + 6,
      fontBold,
      8.5,
      statement.openingBalance > 0 ? COLOR_OBLIGATION : COLOR_CREDIT,
    );
    cursorY = rowBottom;
  }

  if (statement.rows.length === 0) {
    const rowBottom = cursorY - 28;
    page.drawText("No charges or payments recorded in this period.", {
      x: colDateX,
      y: rowBottom + 10,
      font: fontRegular,
      size: 9,
      color: COLOR_MUTED,
    });
    cursorY = rowBottom;
  } else {
    statement.rows.forEach((row, index) => {
      const hasNote = Boolean(row.note) && row.note !== row.description;
      const label = hasNote ? `${row.description} (${row.note})` : row.description;
      // The note on a credit note or a refund can hold an amount that is nowhere else, so it gets its own line.
      const wraps = hasNote && (row.credit > 0 || row.refund > 0) &&
        fontRegular.widthOfTextAtSize(sanitizePdfText(label), 8.2) > descMaxWidth;
      const height = rowHeight + (wraps ? noteHeight : 0);
      if (cursorY - height < MARGIN_BOTTOM + 36) {
        addPage();
        drawLedgerHeader(true);
      }

      const rowBottom = cursorY - height;
      const textY = cursorY - rowHeight + 6.5;
      if (row.payment > 0 || row.credit > 0 || row.refund > 0) {
        page.drawRectangle({
          x: MARGIN_X,
          y: rowBottom,
          width: CONTENT_WIDTH,
          height,
          color: COLOR_PAYMENT_TINT,
        });
      } else if (index % 2 === 1) {
        page.drawRectangle({
          x: MARGIN_X,
          y: rowBottom,
          width: CONTENT_WIDTH,
          height,
          color: COLOR_STRIPE,
        });
      }
      page.drawLine({
        start: { x: MARGIN_X, y: rowBottom },
        end: { x: PAGE_WIDTH - MARGIN_X, y: rowBottom },
        thickness: 0.4,
        color: COLOR_BORDER,
      });

      page.drawText(formatStatementDate(row.date), {
        x: colDateX,
        y: textY,
        font: fontRegular,
        size: 8,
        color: COLOR_INK,
      });

      page.drawText(truncateToWidth(wraps ? row.description : label, fontRegular, 8.2, descMaxWidth), {
        x: colDescX,
        y: textY,
        font: fontRegular,
        size: 8.2,
        color: COLOR_INK,
      });
      if (wraps) {
        page.drawText(truncateToWidth(row.note!, fontRegular, 8.2, descMaxWidth), {
          x: colDescX,
          y: textY - noteHeight,
          font: fontRegular,
          size: 8.2,
          color: COLOR_MUTED,
        });
      }

      if (row.charge > 0 || row.credit > 0) {
        drawRightAligned(
          page,
          fmt(row.credit > 0 ? -row.credit : row.charge),
          colChargeRight,
          textY,
          row.credit > 0 ? fontBold : fontRegular,
          8.2,
          row.credit > 0 ? COLOR_CREDIT : COLOR_EXPENSE,
        );
      } else {
        drawRightAligned(page, "-", colChargeRight, textY, fontRegular, 8.2, COLOR_MUTED);
      }

      if (showVat) {
        const vatText = row.vat == null ? "-" : row.vat > 0 ? fmt(row.credit > 0 ? -row.vat : row.vat) : "No VAT";
        drawRightAligned(page, vatText, colVatRight, textY, fontRegular, 8.2, COLOR_MUTED);
      }

      if (row.payment > 0 || row.refund > 0) {
        drawRightAligned(
          page,
          fmt(row.refund > 0 ? -row.refund : row.payment),
          colPaidRight,
          textY,
          fontBold,
          8.2,
          row.refund > 0 ? COLOR_OBLIGATION : COLOR_INCOME,
        );
      } else {
        drawRightAligned(page, "-", colPaidRight, textY, fontRegular, 8.2, COLOR_MUTED);
      }

      drawRightAligned(
        page,
        fmt(row.runningBalance),
        colBalRight,
        textY,
        fontBold,
        8.2,
        row.runningBalance > 0
          ? COLOR_INK
          : row.runningBalance < 0
            ? COLOR_CREDIT
            : COLOR_MUTED,
      );

      cursorY = rowBottom;
    });
  }

  // ─── Totals row ─────────────────────────────────────────────────────────────
  if (cursorY - 26 < MARGIN_BOTTOM + 20) {
    addPage();
  }
  const totalsBottom = cursorY - 24;
  page.drawRectangle({
    x: MARGIN_X,
    y: totalsBottom,
    width: CONTENT_WIDTH,
    height: 24,
    color: COLOR_SURFACE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.75,
  });
  page.drawText("Totals", {
    x: colDescX,
    y: totalsBottom + 8,
    font: fontBold,
    size: 8.8,
    color: COLOR_INK,
  });
  drawRightAligned(
    page,
    fmt(netCharged),
    colChargeRight,
    totalsBottom + 8,
    fontBold,
    8.8,
    COLOR_EXPENSE,
  );
  if (showVat) {
    drawRightAligned(page, fmt(netVat), colVatRight, totalsBottom + 8, fontBold, 8.8, COLOR_MUTED);
  }
  drawRightAligned(
    page,
    fmt(netReceived),
    colPaidRight,
    totalsBottom + 8,
    fontBold,
    8.8,
    COLOR_INCOME,
  );
  drawRightAligned(
    page,
    fmt(statement.closingBalance),
    colBalRight,
    totalsBottom + 8,
    fontBold,
    8.8,
    statement.closingBalance > 0 ? COLOR_OBLIGATION : COLOR_CREDIT,
  );

  // ─── Footers on every page ──────────────────────────────────────────────────
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    p.drawLine({
      start: { x: MARGIN_X, y: MARGIN_BOTTOM - 12 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: MARGIN_BOTTOM - 12 },
      thickness: 0.5,
      color: COLOR_BORDER,
    });
    p.drawText(
      "Generated by Sika - Please review and flag any payment differences to reconcile.",
      {
        x: MARGIN_X,
        y: MARGIN_BOTTOM - 24,
        font: fontRegular,
        size: 7.5,
        color: COLOR_MUTED,
      },
    );
    drawRightAligned(
      p,
      `Page ${idx + 1} of ${totalPages}`,
      PAGE_WIDTH - MARGIN_X,
      MARGIN_BOTTOM - 24,
      fontRegular,
      7.5,
      COLOR_MUTED,
    );
  });

  return pdfDoc.save();
}
