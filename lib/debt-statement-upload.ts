import { extractText, getDocumentProxy } from "unpdf";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { parseDebtStatement } from "@/lib/debt-statement-import";

export const MAX_STATEMENT_FILE_SIZE = 5 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_TEXT_LENGTH = 200_000;

export class DebtStatementUploadError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function readPdf(bytes: Uint8Array) {
  try {
    const pdf = await getDocumentProxy(bytes, { stopAtErrors: true });
    try {
      if (pdf.numPages > MAX_PAGES) {
        throw new DebtStatementUploadError(`Upload a statement with at most ${MAX_PAGES} PDF pages.`);
      }
      return (await extractText(pdf, { mergePages: true })).text;
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    if (error instanceof DebtStatementUploadError) throw error;
    throw new DebtStatementUploadError("This PDF could not be read. Upload an unlocked, text-based PDF or enter the statement manually.");
  }
}

export async function previewDebtStatementFile(file: FormDataEntryValue | null, currency: string = DEFAULT_CURRENCY) {
  if (!(file instanceof File) || !file.size) {
    throw new DebtStatementUploadError("Choose a statement file to import.");
  }
  if (file.size > MAX_STATEMENT_FILE_SIZE) {
    throw new DebtStatementUploadError("Upload a statement no larger than 5 MB.", 413);
  }

  const extension = file.name.toLowerCase().split(".").at(-1);
  if (!extension || !["pdf", "csv", "txt"].includes(extension)) {
    throw new DebtStatementUploadError("Upload a PDF, CSV or text statement.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf = new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
  if ((extension === "pdf") !== isPdf) {
    throw new DebtStatementUploadError("The file contents do not match its extension.");
  }

  const text = isPdf ? await readPdf(bytes) : new TextDecoder().decode(bytes);
  if (!text.trim() || (isPdf && !/\p{L}/u.test(text))) {
    throw new DebtStatementUploadError(isPdf
      ? "This PDF does not contain selectable text. For scanned statements, enter the statement manually."
      : "This statement file does not contain any text.");
  }
  if (text.length > MAX_TEXT_LENGTH || (!isPdf && text.includes("\0"))) {
    throw new DebtStatementUploadError("Upload a readable statement export for a single billing period.");
  }

  const preview = parseDebtStatement(text, currency);
  if (preview.currency.foreign) {
    throw new DebtStatementUploadError(
      `This statement is in ${preview.currency.foreign}, but this workspace is in ${currency}. Sika does not convert amounts, so it cannot be imported here.`,
    );
  }
  if (preview.multiplePeriods) {
    throw new DebtStatementUploadError("Upload a statement for just one billing period.");
  }
  if (preview.confidence === "none") {
    throw new DebtStatementUploadError("No statement summary fields were recognized. Try another export or enter the statement manually.");
  }
  return preview;
}
