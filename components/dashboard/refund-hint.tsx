import { Button } from "@/components/ui/button";
import type { RefundSuggestion } from "@/lib/refund-suggestions";

/** What a payment may be a refund of. Nothing changes until someone takes it. */
export function RefundHint({ suggestion, ask, onUse }: {
  suggestion: RefundSuggestion;
  /** Ask whether it is one, when nobody has said. */
  ask?: boolean;
  onUse: (category: string) => void;
}) {
  const { category, reason } = suggestion;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border border-border/60 bg-secondary/40 p-3 text-[13px]">
      <p className="min-w-0 flex-1 basis-48">{ask && <strong className="font-semibold">Is this a refund? </strong>}{reason}</p>
      {(ask || category) && (
        <Button type="button" size="sm" variant="outline" className="h-10 max-w-full" onClick={() => onUse(category ?? "")}>
          <span className="truncate">{ask ? `Yes, a refund${category ? ` of ${category}` : ""}` : `Use ${category}`}</span>
        </Button>
      )}
    </div>
  );
}
