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
import { PostponeDialog } from "@/components/postpone-dialog";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";

export type MoveTarget = { date: string; time?: string; surveyor?: string };
const half = (t: string) => ((hourOf(t) ?? 9) < 12 ? "am" : "pm");

// 改期（拖曳、請假衝突一鍵改期共用）：檢查非工作日、同時段已有案件，改完跳「復原」
export function useReschedule() {
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const { guard, alert: nonWorkdayAlert } = useNonWorkdayGuard();
  const { data: cases = [] } = useQuery<SurveyCase[]>({ queryKey: ["/api/cases"] });
  const [clash, setClash] = useState<{ c: SurveyCase; to: Required<MoveTarget>; other: SurveyCase; run: () => void } | null>(null);
  // 已經過的案件拖到別天：先問要不要改用延期
  const [pastMv, setPastMv] = useState<{ c: SurveyCase; to: Required<MoveTarget>; go: () => void } | null>(null);
  const [pp, setPp] = useState<{ c: SurveyCase; init: { date: string; time: string } } | null>(null);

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
    const go = () => guard(to.date, check);
    if (to.date !== c.surveyDate && c.surveyDate < format(new Date(), "yyyy-MM-dd") && !isPostponed(c)) { setPastMv({ c, to, go }); return; }
    go();
  };

  const alert = (
    <>
      {nonWorkdayAlert}
      <AlertDialog open={!!pastMv} onOpenChange={(o) => { if (!o) setPastMv(null); }}>
        <AlertDialogContent data-testid="past-move-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>這件案件的日期已經過了，要改用「延期」嗎？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>原本排在 <b>{pastMv && fmtDate(pastMv.c.surveyDate)}</b>，要改到 <b>{pastMv && fmtDate(pastMv.to.date)}</b>。</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li><b>延期</b>（建議）：原日期留下延期紀錄，新日期另建一件新案件；報表、測量案件排程都對得上。</li>
                  <li><b>仍要改期</b>：直接把這件搬到新日期，原日期不會留下紀錄（只適合當初日期登記錯誤）。</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button type="button" variant="outline" onClick={() => { const g = pastMv?.go; setPastMv(null); g?.(); }} data-testid="button-past-move-force">仍要改期</Button>
            <AlertDialogAction
              onClick={() => { const m = pastMv!; setPastMv(null); setPp({ c: m.c, init: { date: m.to.date, time: m.to.time } }); }}
              className="bg-amber-600 hover:bg-amber-700 text-white"
              data-testid="button-past-move-postpone"
            >
              改用延期
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <PostponeDialog open={!!pp} onOpenChange={(o) => { if (!o) setPp(null); }} caseData={pp?.c ?? null} initial={pp?.init ?? null} />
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
