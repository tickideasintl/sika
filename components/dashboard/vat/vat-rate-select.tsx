"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** The UK rates, and whichever other one is already saved. */
export function VatRateSelect({ value, onChange }: {
  /** A percentage. */
  value: string;
  onChange: (rate: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id}>VAT rate</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-9 w-24"><SelectValue /></SelectTrigger>
        <SelectContent>
          {[...new Set(["20", "5", "0", value])].map((rate) => (
            <SelectItem key={rate} value={rate}>{rate}%</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
