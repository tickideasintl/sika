"use client";

import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/hooks/use-api";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

export const send = <Result,>(url: string, method: "POST" | "PATCH" | "DELETE", body?: object) =>
  apiFetch<Result>(url, {
    method,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });

/** Runs a save, says how it went, and keeps the reason on screen when it fails. */
export function useSave() {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = async (work: () => Promise<unknown>, done: { title: string; description?: string }) => {
    setSaving(true);
    setFailure(null);
    try {
      await work();
      toast(done);
      return true;
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Try again.");
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { saving, failure, save };
}

export function FormDialog({
  title,
  description,
  submit,
  saving,
  failure,
  onSubmit,
  onClose,
  extraAction,
  canSubmit = true,
  children,
}: {
  title: string;
  description: string;
  submit: string;
  saving: boolean;
  failure: string | null;
  /** Returns false when something needs fixing, and the first such field is focused. */
  onSubmit: () => boolean;
  onClose: () => void;
  extraAction?: ReactNode;
  canSubmit?: boolean;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (saving || onSubmit()) return;
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form ref={form} onSubmit={handleSubmit} noValidate className="space-y-4">
          {children}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              Not saved. {failure}{/[.!?]$/.test(failure) ? "" : "."} Nothing you typed was lost.
            </p>
          )}
          <DialogFooter>
            {extraAction && <div className="sm:mr-auto">{extraAction}</div>}
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={saving || !canSubmit}>
              {saving && <Loader2 className="animate-spin" />}
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FieldError({ id, children }: { id?: string; children?: string }) {
  return children ? <p id={id} className="text-sm text-destructive">{children}</p> : null;
}

export function TextField({
  label,
  value,
  onChange,
  type = "text",
  error,
  hint,
  large = false,
  ...rest
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "money" | "whole" | "date";
  error?: string;
  hint?: ReactNode;
  large?: boolean;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
}) {
  const id = useId();
  const number = type === "money" || type === "whole";
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={number ? "number" : type}
        {...(number && {
          inputMode: type === "money" ? "decimal" as const : "numeric" as const,
          step: type === "money" ? "any" : "1",
          min: "0",
          placeholder: type === "money" ? "0.00" : undefined,
        })}
        autoComplete="off"
        className={cn(number && "tabular-nums", large && "h-12 text-lg font-semibold")}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-help` : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        {...rest}
      />
      {error
        ? <FieldError id={`${id}-help`}>{error}</FieldError>
        : hint && <p id={`${id}-help`} className="text-xs text-muted-foreground tabular-nums">{hint}</p>}
    </div>
  );
}

/** What a form is about to change, in a box that screen readers hear update. */
export function Preview({ children }: { children: ReactNode }) {
  return (
    <div aria-live="polite" className="rounded-xl border border-border/60 bg-sunken px-3.5 py-3 text-[13px]">
      {children}
    </div>
  );
}

export function PreviewLine({ label, value, total = false }: { label: string; value: string; total?: boolean }) {
  return (
    <p
      className={cn(
        "flex items-baseline justify-between gap-3.5 border-t border-border/60 py-2 first:border-t-0 first:pt-0 last:pb-0",
        total && "border-border font-semibold",
      )}
    >
      <span>{label}</span>
      <b className="flex-none font-semibold tabular-nums">{value}</b>
    </p>
  );
}
