import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { applyHolidays, workdayInfo, type WorkdayInfo } from "@shared/holidays";
import type { WorkdayOverride } from "@shared/schema";

type HolidayData = { holidays: Record<string, string>; makeup: Record<string, string>; years: number[] };

// 國定假日＋手動調整的工作日；回傳查某天是否上班的函式
export function useWorkdays() {
  const { data: overrides = [] } = useQuery<WorkdayOverride[]>({ queryKey: ["/api/workdays"] });
  // v2.42.1 伺服器自動取得的年度（內建以外）併進來
  const { data: hol } = useQuery<HolidayData>({ queryKey: ["/api/holidays"], staleTime: 6 * 60 * 60 * 1000 });
  const years = useMemo(() => {
    if (hol) applyHolidays([
      ...Object.entries(hol.holidays || {}).map(([date, label]) => ({ date, label, kind: "off" })),
      ...Object.entries(hol.makeup || {}).map(([date, label]) => ({ date, label, kind: "work" })),
    ]);
    return hol?.years ?? [];
  }, [hol]);
  const map = useMemo(() => new Map(overrides.map((o) => [o.date, o])), [overrides]);
  const info = useMemo(() => (date: string): WorkdayInfo => workdayInfo(date, map), [map, years]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { overrides, info, holidayYears: years };
}
