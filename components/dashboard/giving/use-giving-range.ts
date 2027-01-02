import { useState } from "react";
import { useApiQuery } from "@/hooks/use-api";

interface GivingPeriod {
  period_start: string;
  period_end: string;
}

// Until Apply, the server chooses the workspace year containing the viewer's date.
export function useGivingRange<T extends GivingPeriod>(endpoint: string, today: string, page?: number) {
  const [start, setPeriodStart] = useState<string>();
  const [end, setPeriodEnd] = useState<string>();
  const [params, setParams] = useState(`today=${today}`);
  const query = useApiQuery<T>(`${endpoint}?${params}${page === undefined ? "" : `&page=${page}`}`);
  const periodStart = start ?? query.data?.period_start ?? "";
  const periodEnd = end ?? query.data?.period_end ?? "";

  return {
    query, periodStart, periodEnd, setPeriodStart, setPeriodEnd,
    applyRange: () => setParams(`startDate=${periodStart}&endDate=${periodEnd}`),
  };
}
