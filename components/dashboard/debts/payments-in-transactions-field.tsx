import type { DebtType } from "@/types";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface PaymentsInTransactionsFieldProps {
  id: string;
  debtType: DebtType;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function PaymentsInTransactionsField({
  id,
  debtType,
  checked,
  onChange,
}: PaymentsInTransactionsFieldProps) {
  // Nothing is bought on a loan or mortgage, so only the payments can already
  // be recorded. Runway relies on this being the only reading of "on" there.
  const paymentsOnly = debtType === "loan" || debtType === "mortgage";

  return (
    <div className="space-y-2 rounded-xl border border-border/70 p-4">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={id} className="text-foreground">
          Payments are already in my transactions
        </Label>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onChange}
          aria-describedby={`${id}-help`}
        />
      </div>
      <div id={`${id}-help`} className="space-y-1.5 text-[12.5px] text-muted-foreground">
        <p>
          {paymentsOnly
            ? "Turn this on if your payments to this debt are already in your transactions as spending, such as from a bank import."
            : "Turn this on if your payments to this debt, or the purchases they pay for, are already in your transactions as spending, such as from a bank or card import."}{" "}
          Sika then leaves these payments out of your spending, so nothing is counted twice.
        </p>
        <p>
          It covers past payments too, so earlier totals change. The balance and payment history
          don&apos;t.
        </p>
        <p>If only some are in your transactions, turn it on and add the rest there.</p>
      </div>
    </div>
  );
}
