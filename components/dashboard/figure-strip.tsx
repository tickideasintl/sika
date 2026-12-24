/** Up to three amounts side by side, such as what leaves the bank, what it costs and the VAT. */
export function FigureStrip({ figures }: { figures: readonly (readonly [label: string, value: string])[] }) {
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-xl bg-secondary/50 p-3">
      {figures.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
          <dd className="text-sm font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
