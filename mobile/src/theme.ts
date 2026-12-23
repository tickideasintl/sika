import type { TransactionType } from "@sika/core";

export const colors = {
  paper: "#F8F7F2",
  card: "#FFFFFF",
  sunken: "#F0EEE7",
  line: "#E1DED3",
  inputBorder: "#8F8B81",
  ink: "#1E211E",
  muted: "#5E625A",
  brand: "#146243",
  brandSurface: "#E5F2E8",
  hero: "#10291D",
  heroInk: "#F1FBF5",
  heroMuted: "#B2CBBB",
  error: "#9F2544",
  errorSurface: "#FDF0F3",
  obligation: "#83500E",
  obligationSurface: "#FFF3DB",
};

export const movement: Record<TransactionType, { label: string; ink: string; surface: string }> = {
  income: { label: "Income", ink: "#075A41", surface: "#E5F4EC" },
  expense: { label: "Expense", ink: "#9F2544", surface: "#FBEBEF" },
  giving: { label: "Giving", ink: "#83500E", surface: "#FFF3DB" },
};
