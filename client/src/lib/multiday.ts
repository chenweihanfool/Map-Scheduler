import { useMemo } from "react";
import { useWorkdays } from "@/hooks/use-workdays";
import { caseDates, coversDate, isMultiDay, occupiesHalf, type SurveyCase } from "@shared/schema";

type DayCase = Pick<SurveyCase, "surveyDate" | "endDate" | "scheduledTime">;

// 多日作業的案件在畫面上出現在哪幾天：第一天一定出現，之後只出現在工作日（跳過週末、國定假日）
export function useCaseDays() {
  const { info } = useWorkdays();
  return useMemo(() => {
    const workDates = (c: DayCase) => caseDates(c).filter((d, i) => i === 0 || info(d).workday);
    const onDay = (c: DayCase, d: string) => d === c.surveyDate || (coversDate(c, d) && info(d).workday);
    // 「第 2/3 天」；單日案件回傳空字串
    const dayTag = (c: DayCase, d?: string) => {
      if (!isMultiDay(c)) return "";
      const ds = workDates(c), i = d ? ds.indexOf(d) : -1;
      return i < 0 ? `多日 ${ds.length} 天` : `第 ${i + 1}/${ds.length} 天`;
    };
    return { workDates, onDay, dayTag };
  }, [info]);
}

// 兩件是否佔到同一個半天（同一位測量員才需要比）
export function casesOverlap(a: DayCase, b: DayCase): boolean {
  return caseDates(a).some((d) => coversDate(b, d) && (["am", "pm"] as const).some((h) => occupiesHalf(a, d, h) && occupiesHalf(b, d, h)));
}
