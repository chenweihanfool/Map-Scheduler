import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { fmtDate } from "@/lib/date-style";
import { hourOf } from "@/lib/recommend-date";
import { useNonWorkdayGuard } from "@/components/nonworkday-alert";
import { patchCase, StaleError, useUndoToast } from "@/lib/undo";
import { addDaysIso, daysBetween, isMultiDay, isPostponed, lastDateOf, involves, helpersOf, type SurveyCase } from "@shared/schema";
import { casesOverlap } from "@/lib/multiday";

export type MoveTarget = { date: string; time?: string; surveyor?: string };
const half = (t: string) => ((hourOf(t) ?? 9) < 12 ? "am" : "pm");

// 改期（拖曳、請假衝突一鍵改期共用）：檢查非工作日、同時段已有案件，改完跳「復原」
export function useReschedule() {
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const { guard, alert: nonWorkdayAlert } = useNonWorkdayGuard();
  const { data: cases = [] } = useQuery<SurveyCase[]>({ queryKey: ["/api/cases"] });
  const [clash, setClash] = useState<{ c: SurveyCase; to: Required<MoveTarget>; other: SurveyCase; run: () => void } | null>(null);

  const doMove = async (c: SurveyCase, to: Required<MoveTarget>, quiet?: boolean) => {
    const before = { surveyDate: c.surveyDate, endDate: c.endDate ?? null, scheduledTime: c.scheduledTime, surveyor: c.surveyor, helpers: c.helpers ?? null };   // 協辦一起還原（拖到協辦那一列會換主辦）
    try {
      const updated = await patchCase(c.id, { surveyDate: to.date, scheduledTime: to.time, surveyor: to.surveyor }, c.updatedAt);
      await queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      if (!quiet) {
        undoToast(
          `已改到 ${fmtDate(to.date)} ${to.time}${to.surveyor !== c.surveyor ? `・${to.surveyor}` : ""}`,
          `${c.caseNumber || ""} ${c.landParcel}`.trim(),
          async () => { await patchCase(c.id, before, updated.updatedAt); await queryClient.invalidateQueries({ queryKey: ["/api/cases"] }); },
        );
      }
      return updated;
    } catch (e) {
      if (e instanceof StaleError) {
        await queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
        toast({ title: "沒有改期：這件剛被其他人修改過", description: "畫面已更新成最新內容，請再確認一次", variant: "destructive" });
      } else {
        toast({ title: "改期失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
      }
      return null;
    }
  };

  // to.time 沒給就沿用原時間；to.surveyor 沒給就沿用原測量員
  const move = (c: SurveyCase, target: MoveTarget, opts: { quiet?: boolean; onDone?: (u: SurveyCase | null) => void } = {}) => {
    const to = { date: target.date, time: target.time ?? c.scheduledTime, surveyor: target.surveyor ?? c.surveyor };
    if (to.date === c.surveyDate && to.time === c.scheduledTime && to.surveyor === c.surveyor) return;
    const run = () => { doMove(c, to, opts.quiet).then((u) => opts.onDone?.(u)); };
    // 多日作業整段平移（伺服器也會平移最後一天），整段期間任何半天撞到都提醒
    const moved = { surveyDate: to.date, endDate: isMultiDay(c) ? addDaysIso(lastDateOf(c), daysBetween(c.surveyDate, to.date)) : null, scheduledTime: to.time };
    // 主辦與協辦在新時段都不能已有案件
    const who = [to.surveyor, ...helpersOf(c).filter((h) => h !== to.surveyor)];
    const other = cases.find((x) => x.id !== c.id && !isPostponed(x) && who.some((w) => involves(x, w)) && casesOverlap(moved, x));
    const check = () => (other ? setClash({ c, to, other, run }) : run());
    guard(to.date, check);
  };

  const alert = (
    <>
      {nonWorkdayAlert}
      <AlertDialog open={!!clash} onOpenChange={(o) => { if (!o) setClash(null); }}>
        <AlertDialogContent data-testid="reschedule-clash">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />這個時段已有案件
            </AlertDialogTitle>
            <AlertDialogDescription>
              {clash && <>{clash.to.surveyor} {isMultiDay(clash.c) ? "這段期間" : `${fmtDate(clash.to.date)} ${half(clash.to.time) === "am" ? "上午" : "下午"}`}已有「{fmtDate(clash.other.surveyDate)} {clash.other.scheduledTime} {clash.other.caseType} {clash.other.landParcel}」，仍要改到這個時段嗎？</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const r = clash?.run; setClash(null); r?.(); }} className="bg-amber-600 hover:bg-amber-700 text-white" data-testid="button-clash-confirm">
              仍要改期
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
  return { move, alert };
}

// 拖曳用的資料格式
export const DRAG_TYPE = "application/x-ms-case";
export const DRAG_DAY = "application/x-ms-case-day";   // 從多日作業的第幾天拖起
// 放到某天時新的第一天：從多日作業的第 N 天拖，就讓第 N 天落在放下的那天
export function dropStartDate(c: SurveyCase, e: React.DragEvent, target: string) {
  const from = e.dataTransfer.getData(DRAG_DAY);
  return from && isMultiDay(c) ? addDaysIso(target, -daysBetween(c.surveyDate, from)) : target;
}
