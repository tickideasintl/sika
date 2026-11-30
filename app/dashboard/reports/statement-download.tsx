"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useWorkspace } from "@/contexts/workspace-context";
import { apiFetchBlob } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { statementFilename, statementRange, type StatementFormat, type StatementPeriod } from "@/lib/transaction-statement";

export function StatementDownload() {
  const { activeWorkspace } = useWorkspace();
  const { toast } = useToast();
  const [period, setPeriod] = useState<StatementPeriod>("month");
  const [date, setDate] = useState("");
  const [downloading, setDownloading] = useState<StatementFormat | null>(null);
  const range = statementRange(period, date);

  useEffect(() => {
    const today = new Date();
    const month = String(today.getMonth() + 1).padStart(2, "0");
    const day = String(today.getDate()).padStart(2, "0");
    setDate(`${today.getFullYear()}-${month}-${day}`);
  }, []);

  async function download(format: StatementFormat) {
    if (!range || !activeWorkspace || downloading) return;
    setDownloading(format);
    try {
      const query = new URLSearchParams({ period, date, format });
      const blob = await apiFetchBlob(`/api/transactions/statement?${query}`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = statementFilename(period, range, format);
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast({
        title: "Could not download statement",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDownloading(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Transaction statements</CardTitle>
        <CardDescription>
          Download transactions as CSV, or get a printable statement with incoming and outgoing totals.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="statement-period">Period</Label>
            <select
              id="statement-period"
              value={period}
              onChange={(event) => setPeriod(event.target.value as StatementPeriod)}
              className="h-11 w-full rounded-[11px] border border-input bg-sunken px-3.5 text-sm focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
            >
              <option value="week">Week (Monday–Sunday)</option>
              <option value="month">Calendar month</option>
              <option value="quarter">Calendar quarter</option>
            </select>
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="statement-date">Any date in the {period}</Label>
            <Input
              id="statement-date"
              type="date"
              min="1000-01-01"
              max="9999-12-31"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              aria-describedby="statement-range"
            />
          </div>
        </div>
        <p id="statement-range" role="status" className="text-sm text-muted-foreground">
          {range ? `Covers ${range.startDate} to ${range.endDate}, inclusive.` : "Choose a valid date to see the statement range."}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button type="button" onClick={() => void download("html")} disabled={!range || !activeWorkspace || !!downloading}>
            {downloading === "html" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
            {downloading === "html" ? "Preparing statement…" : "Download printable statement"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void download("csv")} disabled={!range || !activeWorkspace || !!downloading}>
            {downloading === "csv" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
            {downloading === "csv" ? "Preparing CSV…" : "Download transaction CSV"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
