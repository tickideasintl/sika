"use client";

import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspace } from "@/contexts/workspace-context";
import { useToast } from "@/hooks/use-toast";

const months = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function WorkspaceYearSettings() {
  const { activeWorkspace, updateWorkspace } = useWorkspace();
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  if (!activeWorkspace) return null;
  const { id, name, year_end_month: month, role } = activeWorkspace;

  async function changeMonth(value: string) {
    setSaving(true);
    try {
      await updateWorkspace(id, { year_end_month: Number(value) });
    } catch (error) {
      toast({
        title: "Could not change the year end",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" id="year-end-label" className="flex items-center gap-2">
          <CalendarDays className="size-4 text-brand" aria-hidden="true" />
          Year ends
        </CardTitle>
        <CardDescription>Used for reports and yearly transaction statements in {name}.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
          <Select value={String(month)} onValueChange={changeMonth} disabled={saving || role !== "owner"}>
            <SelectTrigger aria-labelledby="year-end-label" aria-describedby="year-dates" className="h-11 sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((label, index) => (
                <SelectItem key={label} value={String(index + 1)}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p id="year-dates" role="status" className="text-sm font-medium">
            1 {months[month % 12]} to the last day of {months[month - 1]}
          </p>
        </div>
        {role !== "owner" && (
          <p className="text-sm text-muted-foreground">Only the workspace owner can change the year end.</p>
        )}
      </CardContent>
    </Card>
  );
}
