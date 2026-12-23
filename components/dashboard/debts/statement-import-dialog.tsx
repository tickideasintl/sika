"use client";

import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { apiFetch } from "@/hooks/use-api";
import type { DebtStatementImportPreview } from "@/lib/debt-statement-import";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function StatementImportDialog({
  debtId,
  onClose,
  onPreview,
}: {
  debtId: string;
  onClose: () => void;
  onPreview: (preview: DebtStatementImportPreview) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function preview(event: FormEvent) {
    event.preventDefault();
    if (!file || loading) return;
    setLoading(true);
    setError(null);
    const body = new FormData();
    body.set("file", file);
    try {
      onPreview(await apiFetch<DebtStatementImportPreview>(
        `/api/debts-credits/${debtId}/statements/import`,
        { method: "POST", body },
      ));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not read the statement.");
      setLoading(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import statement</DialogTitle>
          <DialogDescription>
            Upload a text-based PDF, CSV or text export for one billing period. You’ll review the details before saving.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={preview} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="debt-statement-file">Statement file</Label>
            <Input
              id="debt-statement-file"
              type="file"
              accept=".pdf,.csv,.txt"
              disabled={loading}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setError(null);
              }}
            />
          </div>
          {error && <p role="alert" className="text-[12.5px] text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button type="submit" className="flex-1" disabled={!file || loading}>
              {loading && <Loader2 className="mr-2 size-4 animate-spin" />}
              {loading ? "Reading statement…" : "Review statement"}
            </Button>
            <Button type="button" variant="outline" disabled={loading} onClick={onClose}>Cancel</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
