"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** Two or three exclusive choices side by side. */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onChange,
  hideLabel = false,
}: {
  label: string;
  options: { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
  /** Keeps the label for screen readers only, where the choices speak for themselves. */
  hideLabel?: boolean;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <Label id={labelId} className={hideLabel ? "sr-only" : undefined}>{label}</Label>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="flex gap-1.5 rounded-xl border border-border bg-secondary/40 p-1"
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            onClick={() => onChange(option.value)}
            className={cn(
              "min-h-10 flex-1 rounded-[9px] px-2 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              option.value === value
                ? "bg-secondary font-semibold text-foreground ring-1 ring-foreground/20"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
