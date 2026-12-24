import { useMemo, useState } from "react";
import { useToday, useOnDayChange } from "@/lib/use-today";
import { fmtCaseDate, fmtDate, fmtDateTime, fmtMonth } from "@/lib/date-style";
import { useQuery } from "@tanstack/react-query";
import { 
  format, 
  startOfMonth, 
  endOfMonth, 
  eachDayOfInterval, 
  isSameMonth, 
  startOfWeek,
  endOfWeek,

  isBefore,
  startOfDay,
  addMonths,
  subMonths
} from "date-fns";
import { zhTW } from "date-fns/locale";
import { ChevronLeft, ChevronRight, Plus, UserX, Maximize2, Pencil, CalendarDays, Sparkles, Briefcase, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { LEAVE_TYPES, isMultiDay, isPostponed, isPostponePending, subsOf, helpersOf, involves, isHelperOf, type SurveyCase, type Surveyor, type SurveyorLeave } from "@shared/schema";
import { useCaseDays } from "@/lib/multiday";
import { LeaveForm, leaveStyle, leaveBarClass } from "@/components/leave-form";
import { applicantText } from "@/lib/receive";
import { surveyorColorStyle } from "@/lib/surveyor-colors";
import { useWorkdays } from "@/hooks/use-workdays";
import { useReschedule, DRAG_TYPE, DRAG_DAY, dropStartDate } from "@/lib/reschedule";
import { useSurveyorVisibility, ASSISTANTS_KEY } from "@/lib/surveyor-visibility";
import { assistantLeavesOn, useAssistants } from "@/lib/assistants";
import { SurveyorVisibilityMenu } from "@/components/surveyor-visibility-menu";
import type { WorkdayInfo } from "@shared/holidays";
import { WorkdayEditor } from "@/components/workday-editor";
import { AssistantLeavesDialog } from "@/components/assistant-leaves-dialog";

// 請假時段：同一天只顯示時間，跨天加上月/日
const leavePeriod = (l: SurveyorLeave) => {
  const [sd, st] = l.startDatetime.split(" "), [ed, et] = l.endDatetime.split(" ");
  const md = (d: string) => d.slice(5).replace("-", "/");
  return sd === ed ? `${st}~${et}` : `${md(sd)} ${st}~${md(ed)} ${et}`;
};

// 一筆請假在某一週的橫條：從第 start 欄到第 end 欄（含），lane 為第幾條
interface LeaveSegment {
  leave: SurveyorLeave;
  group: SurveyorLeave[];   // 同類型、同時段的請假合成一條（例 三人同一天出差／上課）
  start: number;
  end: number;
  lane: number;
  isStart: boolean; // 這一段是請假的第一天
  isEnd: boolean;   // 這一段是請假的最後一天
}

const BAR_H = 20;  // 橫條高度（px）
const BAR_GAP = 2; // 橫條間距（px）

interface CalendarViewProps {
  cases: SurveyCase[];
  currentMonth: Date;
  onMonthChange: (date: Date) => void;
  onDateClick: (date: Date) => void;
  onCaseClick: (surveyCase: SurveyCase) => void;
  surveyorFilter: string;
  caseTypeFilter: string;
  showVacantOnly: boolean;
  dimPastCases: boolean;
}

const MAX_CASES_PER_DAY = 10;

const WEEKDAYS_ALL = ["日", "一", "二", "三", "四", "五", "六"];
const WEEKDAYS_WORK = ["一", "二", "三", "四", "五"];


export function CalendarView({ 
  cases, 
  currentMonth, 
  onMonthChange, 
  onDateClick,
  onCaseClick,
  surveyorFilter,
  caseTypeFilter,
  showVacantOnly,
  dimPastCases,
}: CalendarViewProps) {
  const todayIso = useToday();   // 換日時跟著更新
  const today = startOfDay(new Date(`${todayIso}T00:00:00`));
  const [detailDay, setDetailDay] = useState<{ date: Date; dateKey: string } | null>(null);
  const [hideWeekends, setHideWeekends] = useState(true);
  // 拖曳改期：把案件拖到別的日期（時間不變）；dropKey 是目前滑過的那一格
  const { move, alert: rescheduleAlert } = useReschedule();
  const [dropKey, setDropKey] = useState<string | null>(null);
  // 精簡模式：格子裡每位測量員一行（件數與時段），請假標在名字旁，不畫橫條；會記住
  const [compact, setCompactState] = useState(() => { try { return localStorage.getItem("ms-cal-compact") === "1"; } catch { return false; } });
  const setCompact = (v: boolean) => { setCompactState(v); try { localStorage.setItem("ms-cal-compact", v ? "1" : "0"); } catch { /* 只影響這次 */ } };
  const [editWorkdays, setEditWorkdays] = useState(false);
  const { info: dayInfo } = useWorkdays();
  const { workDates, dayTag } = useCaseDays();
  // 開關與內容分開：關閉時保留內容，淡出動畫期間標題不會變空白
  const [openLeave, setOpenLeave] = useState<SurveyorLeave | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [editingLeave, setEditingLeave] = useState(false);
  const showLeave = (l: SurveyorLeave) => {
    setEditingLeave(false);
    setOpenLeave(l);
    setLeaveOpen(true);
  };
  const closeLeave = () => setLeaveOpen(false);

  const { data: surveyorsList = [] } = useQuery<Surveyor[]>({
    queryKey: ["/api/surveyors"],
  });

  const { data: leavesList = [] } = useQuery<SurveyorLeave[]>({
    queryKey: ["/api/leaves"],
  });

  const surveyorColors = useMemo(() => {
    const colors: Record<string, string> = {};
    surveyorsList.forEach((surveyor, index) => {
      colors[surveyor.name] = surveyorColorStyle(surveyor, index).chip;
    });
    return colors;
  }, [surveyorsList]);

  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(currentMonth);
  const calendarStart = startOfWeek(monthStart, { weekStartsOn: hideWeekends ? 1 : 0 });
  const calendarEnd = endOfWeek(monthEnd, { weekStartsOn: hideWeekends ? 1 : 0 });

  const days = useMemo(() => {
    const allDays = eachDayOfInterval({ start: calendarStart, end: calendarEnd });
    if (hideWeekends) {
      return allDays.filter(d => d.getDay() !== 0 && d.getDay() !== 6);
    }
    return allDays;
  }, [calendarStart, calendarEnd, hideWeekends]);

  // 使用者自己設定的測量員顯示方式（隱藏的不列出；點右側卡片篩選那位時照常顯示）
  const { visOf } = useSurveyorVisibility();
  const { assistants, leaves: asstLeaves } = useAssistants();
  const showAsst = assistants.length > 0 && visOf(ASSISTANTS_KEY) !== "hide";
  const [asstDay, setAsstDay] = useState<string | null>(null);   // 點「助理休 N」打開的那天
  const shown = (name: string) => surveyorFilter === name || visOf(name) !== "hide";
  const isDim = (name: string) => surveyorFilter !== name && visOf(name) === "dim";

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      // 篩選某位測量員時，他協辦的案件也列出（畫在主辦底下，標「協」）
      const matchesSurveyor = !surveyorFilter || surveyorFilter === "all" || involves(c, surveyorFilter);
      const matchesCaseType = !caseTypeFilter || caseTypeFilter === "all" || c.caseType === caseTypeFilter;
      return matchesSurveyor && matchesCaseType && (shown(c.surveyor) || helpersOf(c).some(shown));
    });
  }, [cases, surveyorFilter, caseTypeFilter, visOf]);

  // 每天的排件量（判斷空檔用）：套用測量員／類型篩選，但被「測量員顯示」隱藏的人照樣算
  const loadByDate = useMemo(() => {
    const map = new Map<string, number>();
    cases.forEach((c) => {
      if (isPostponed(c)) return;
      if (surveyorFilter && surveyorFilter !== "all" && !involves(c, surveyorFilter)) return;
      if (caseTypeFilter && caseTypeFilter !== "all" && c.caseType !== caseTypeFilter) return;
      workDates(c).forEach((d) => map.set(d, (map.get(d) || 0) + 1));   // 多日作業每一天都算
    });
    return map;
  }, [cases, surveyorFilter, caseTypeFilter, workDates]);

  const casesByDate = useMemo(() => {
    const map = new Map<string, SurveyCase[]>();
    filteredCases.forEach((c) => {
      // 多日作業出現在每個工作天
      workDates(c).forEach((dateKey) => {
        if (!map.has(dateKey)) map.set(dateKey, []);
        map.get(dateKey)!.push(c);
      });
    });
    // 多日作業接續的日子排最前面（整天都在做）
    map.forEach((cases, d) => {
      const t = (c: SurveyCase) => (c.surveyDate < d ? "00:00" : c.scheduledTime);
      cases.sort((a, b) => t(a).localeCompare(t(b)));
    });
    return map;
  }, [filteredCases, workDates]);

  // 篩選測量員時，請假也只顯示該測量員的
  const filteredLeaves = useMemo(
    () => leavesList.filter((l) => (!surveyorFilter || surveyorFilter === "all" || l.surveyorName === surveyorFilter) && shown(l.surveyorName)),
    [leavesList, surveyorFilter, visOf],
  );

  const leavesByDate = useMemo(() => {
    const map = new Map<string, SurveyorLeave[]>();
    filteredLeaves.forEach((leave) => {
      if (!leave.startDatetime || !leave.endDatetime) return;
      const startDate = leave.startDatetime.substring(0, 10);
      const endDate = leave.endDatetime.substring(0, 10);
      const start = new Date(startDate);
      const end = new Date(endDate);
      const cur = new Date(start);
      while (cur <= end) {
        const dateKey = format(cur, "yyyy-MM-dd");
        if (!map.has(dateKey)) map.set(dateKey, []);
        map.get(dateKey)!.push(leave);
        cur.setDate(cur.getDate() + 1);
      }
    });
    return map;
  }, [filteredLeaves]);

  // 依週切開：每週一列，請假跨天時在該週畫成一條橫條，跨週就在下一週接著畫
  const cols = hideWeekends ? 5 : 7;
  const weeks = useMemo(() => {
    // 同類型、同起訖時間的請假合併成一條橫條，避免一天多人請假時橫條疊好幾層把格子擠扁
    const merged = new Map<string, SurveyorLeave[]>();
    filteredLeaves.forEach((l) => {
      const key = `${l.leaveType || "休假"}|${l.startDatetime}|${l.endDatetime}`;
      merged.set(key, [...(merged.get(key) || []), l]);
    });
    const groups = Array.from(merged.values());
    const out: { days: Date[]; segments: LeaveSegment[]; lanes: number; dayLanes: number[] }[] = [];
    for (let i = 0; i < days.length; i += cols) {
      const weekDays = days.slice(i, i + cols);
      const keys = weekDays.map((d) => format(d, "yyyy-MM-dd"));
      const raw = groups
        .map((group) => {
          const leave = group[0];
          const sd = leave.startDatetime.slice(0, 10), ed = leave.endDatetime.slice(0, 10);
          const idx = keys.map((k, j) => (k >= sd && k <= ed ? j : -1)).filter((j) => j >= 0);
          if (!idx.length) return null;
          return { leave, group, start: idx[0], end: idx[idx.length - 1], isStart: keys[idx[0]] === sd, isEnd: keys[idx[idx.length - 1]] === ed };
        })
        .filter((x): x is Omit<LeaveSegment, "lane"> => !!x)
        .sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
      const laneEnds: number[] = [];
      const segments = raw.map((seg) => {
        let lane = laneEnds.findIndex((e) => e < seg.start);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = seg.end;
        return { ...seg, lane };
      });
      // 每一天只預留蓋到這天的橫條高度，沒有請假的日子案件直接接在日期下面
      const dayLanes = weekDays.map((_, j) => Math.max(0, ...segments.filter((g) => g.start <= j && g.end >= j).map((g) => g.lane + 1)));
      out.push({ days: weekDays, segments, lanes: laneEnds.length, dayLanes });
    }
    return out;
  }, [days, cols, filteredLeaves]);

  const handlePrevMonth = () => onMonthChange(subMonths(currentMonth, 1));
  const handleNextMonth = () => onMonthChange(addMonths(currentMonth, 1));
  const handleToday = () => onMonthChange(new Date());

  const handleDayNumberClick = (day: Date, dateKey: string) => {
    setDetailDay({ date: day, dateKey });
  };

  const handleAddFromDetail = () => {
    if (detailDay) {
      setDetailDay(null);
      onDateClick(detailDay.date);
    }
  };

  const handleCaseClickFromDetail = (surveyCase: SurveyCase) => {
    setDetailDay(null);
    onCaseClick(surveyCase);
  };

  const detailCases = detailDay ? (casesByDate.get(detailDay.dateKey) || []) : [];
  const detailLeaves = detailDay ? (leavesByDate.get(detailDay.dateKey) || []) : [];
  const detailGrouped = detailCases.reduce((acc, c) => {
    if (!acc[c.surveyor]) acc[c.surveyor] = [];
    acc[c.surveyor].push(c);
    return acc;
  }, {} as Record<string, SurveyCase[]>);

  const weekdayLabels = hideWeekends ? WEEKDAYS_WORK : WEEKDAYS_ALL;

  return (
    <div className="space-y-4 xl:space-y-2 xl:flex-1 xl:min-h-0 xl:flex xl:flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={handlePrevMonth} data-testid="button-prev-month">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <h2 className="text-xl font-semibold min-w-[140px] text-center" data-testid="text-current-month">
            {fmtMonth(currentMonth)}
          </h2>
          <Button variant="outline" size="icon" onClick={handleNextMonth} data-testid="button-next-month">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <Button
            variant={hideWeekends ? "default" : "outline"}
            size="sm"
            onClick={() => setHideWeekends(!hideWeekends)}
            data-testid="button-toggle-weekends"
            className="gap-1.5"
          >
            <CalendarDays className="h-4 w-4" />
            {hideWeekends ? "不顯示六日" : "顯示全週"}
          </Button>
          <Button
            variant={compact ? "default" : "outline"}
            size="sm"
            onClick={() => setCompact(!compact)}
            data-testid="button-toggle-compact"
            className="gap-1.5"
            title="格子裡每位測量員只顯示一行：件數與時段，請假標在名字旁；點一下看當天明細"
          >
            <Rows3 className="h-4 w-4" />
            {compact ? "精簡模式" : "詳細模式"}
          </Button>
          <SurveyorVisibilityMenu />
          <Button variant="outline" size="sm" onClick={() => setEditWorkdays(true)} data-testid="button-edit-workdays">
            調整工作日
          </Button>
          <Button variant="outline" onClick={handleToday} data-testid="button-today">
            今天
          </Button>
        </div>
      </div>

      {/* Calendar Grid：每週一列，請假橫條疊在該週上層。
          每週依內容自動長高、完整顯示；寬螢幕時放不下就在月曆框內捲動，星期列固定在上方 */}
      <div className="flex flex-col gap-px bg-border rounded-lg overflow-hidden xl:overflow-y-auto xl:flex-1 xl:min-h-0 thin-scroll">
        <div className={cn("grid gap-px sticky top-0 z-30", hideWeekends ? "grid-cols-5" : "grid-cols-7")}>
          {weekdayLabels.map((day) => (
            <div
              key={day}
              className="bg-muted py-2 xl:py-1 text-center text-sm font-medium"
            >
              {day}
            </div>
          ))}
        </div>

        {weeks.map(({ days: weekDays, segments, lanes, dayLanes }) => (
          <div
            key={format(weekDays[0], "yyyy-MM-dd")}
            className="relative shrink-0"
          >
            <div className={cn("grid gap-px", hideWeekends ? "grid-cols-5" : "grid-cols-7")}>
              {weekDays.map((day, j) => {
          const dateKey = format(day, "yyyy-MM-dd");
          const dayCases = casesByDate.get(dateKey) || [];
          const isCurrentMonth = isSameMonth(day, currentMonth);
          const isTodayDate = dateKey === todayIso;
          const dayOfWeek = day.getDay();
          const hasVacancy = (loadByDate.get(dateKey) || 0) < MAX_CASES_PER_DAY;   // 延期的原案件不算排件量；不受「測量員顯示」隱藏影響
          const wd = dayInfo(dateKey);
          const isWeekend = !wd.workday;   // 週末、國定假日、手動調整的休假都不排件（補班日照常）
          const isPastDay = isBefore(startOfDay(day), today);

          if (showVacantOnly && (!hasVacancy || isWeekend || !isCurrentMonth)) {
            return (
              <div
                key={dateKey}
                className="bg-muted/30 min-h-[110px] p-1"
                data-testid={`calendar-day-${dateKey}`}
              >
                <span className="text-sm text-muted-foreground/50 w-7 h-7 flex items-center justify-center">
                  {format(day, "d")}
                </span>
                {!compact && dayLanes[j] > 0 && <div style={{ height: dayLanes[j] * (BAR_H + BAR_GAP) }} />}
              </div>
            );
          }

          const groupedBySurveyor = dayCases.reduce((acc, c) => {
            if (!acc[c.surveyor]) acc[c.surveyor] = [];
            acc[c.surveyor].push(c);
            return acc;
          }, {} as Record<string, SurveyCase[]>);

          return (
            <div
              key={dateKey}
              className={cn(
                "bg-background min-h-[110px] p-1 relative group flex flex-col",
                !wd.workday && isCurrentMonth && "bg-[repeating-linear-gradient(135deg,rgb(239_68_68/0.06)_0_6px,transparent_6px_12px)]",
                !isCurrentMonth && "bg-muted/50",
                dimPastCases && isPastDay && !isTodayDate && "bg-muted/30",
                dropKey === dateKey && "ring-2 ring-inset ring-primary bg-primary/10",
              )}
              onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (dropKey !== dateKey) setDropKey(dateKey); } }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropKey(null); }}
              onDrop={(e) => {
                e.preventDefault(); setDropKey(null);
                const c = cases.find((x) => x.id === e.dataTransfer.getData(DRAG_TYPE));
                if (c) move(c, { date: dropStartDate(c, e, dateKey) });
              }}
              data-testid={`calendar-day-${dateKey}`}
            >
              {(wd.kind === "holiday" || wd.kind === "off") && isCurrentMonth && (
                <span aria-hidden className="pointer-events-none select-none absolute right-1 bottom-0 font-serif font-black text-6xl leading-none text-red-500/10 dark:text-red-400/10">
                  {wd.label.replace(/[（(].*$/, "").slice(0, 1)}
                </span>
              )}
              {/* Date number + Add button */}
              <div className="relative z-[1] flex items-center justify-between mb-1 xl:mb-0.5 shrink-0">
                <button
                  className={cn(
                    "text-sm w-7 h-7 flex items-center justify-center rounded-full transition-colors",
                    isTodayDate && "bg-primary text-primary-foreground font-bold",
                    !isTodayDate && isCurrentMonth && "hover:bg-muted cursor-pointer",
                    !isCurrentMonth && "text-muted-foreground cursor-pointer hover:bg-muted",
                    // 非工作日：日期紅色加大加粗；補班日藍色
                    !isTodayDate && !wd.workday && "text-lg font-extrabold font-serif w-8 h-8",
                    !isTodayDate && !wd.workday && (isCurrentMonth ? "text-red-600 dark:text-red-400" : "text-red-400/60"),
                    !isTodayDate && wd.kind === "makeup" && "text-lg font-extrabold font-serif w-8 h-8 text-sky-600 dark:text-sky-400",
                  )}
                  onClick={() => handleDayNumberClick(day, dateKey)}
                  data-testid={`button-day-detail-${dateKey}`}
                  title="查看當日案件"
                >
                  {format(day, "d")}
                </button>
                <DayBadge info={wd} weekday={dayOfWeek} dim={!isCurrentMonth} testId={`holiday-${dateKey}`} />
                {showAsst && (() => {
                  // 助理請假只放小標記，不畫橫條；滑鼠移上去看是誰、固定助理搭配哪位測量員
                  const al = assistantLeavesOn(asstLeaves, dateKey);
                  if (!al.length) return null;
                  const names = Array.from(new Set(al.map((l) => l.assistantName)));
                  const tip = names.map((n) => {
                    const a = assistants.find((x) => x.name === n), p = a?.surveyorId ? surveyorsList.find((s) => s.id === a.surveyorId)?.name : null;
                    const ls = al.filter((l) => l.assistantName === n).map((l) => `${l.leaveType} ${l.startDatetime.slice(11)}~${l.endDatetime.slice(11)}`).join("、");
                    return `${n}（${p ? `${p}的助理` : "非固定"}）${ls}`;
                  }).join("\n");
                  return (
                    <button type="button" onClick={(e) => { e.stopPropagation(); setAsstDay(dateKey); }} className={cn("shrink-0 rounded px-1 text-[10px] leading-4 font-medium bg-amber-100 text-amber-800 hover:bg-amber-200 hover:underline dark:bg-amber-950 dark:text-amber-300 cursor-pointer", !isCurrentMonth && "opacity-50")} title={`${tip}\n（點一下查看、修改所有助理請假）`} data-testid={`asst-badge-${dateKey}`}>
                      助理休 {names.length}
                    </button>
                  );
                })()}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity"
                  onClick={() => onDateClick(day)}
                  data-testid={`button-add-${dateKey}`}
                  title="新增案件"
                >
                  <Plus className="h-3 w-3" />
                </Button>
              </div>

              {/* 預留請假橫條的位置（橫條畫在整週的上層） */}
              {!compact && dayLanes[j] > 0 && <div style={{ height: dayLanes[j] * (BAR_H + BAR_GAP) }} />}

              {compact && (
                <CompactDay
                  cases={dayCases}
                  day={dateKey}
                  leaves={leavesByDate.get(dateKey) || []}
                  surveyors={surveyorsList}
                  colors={surveyorColors}
                  dimmed={dimPastCases && isPastDay && !isTodayDate}
                  onOpen={() => handleDayNumberClick(day, dateKey)}
                  isDim={isDim}
                  twoCols={hideWeekends}
                  testId={`compact-${dateKey}`}
                />
              )}

              {/* Cases grouped by surveyor */}
              {!compact && <div className="space-y-1">
                {Object.entries(groupedBySurveyor).map(([surveyor, surveyorCases]) => (
                  <div key={surveyor} className={cn("space-y-0.5", isDim(surveyor) && "opacity-30")}>
                    <div className="text-xs font-medium text-muted-foreground truncate">
                      {surveyor}
                    </div>
                    {surveyorCases.map((c) => (
                      <CaseChip
                        key={c.id}
                        surveyCase={c}
                        colorClass={surveyorColors[surveyor] || "bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200 border-gray-200 dark:border-gray-700"}
                        dimmed={dimPastCases && isPastDay && !isTodayDate}
                        onClick={() => onCaseClick(c)}
                        draggable
                        wrap
                        day={dateKey}
                      />
                    ))}
                  </div>
                ))}
              </div>}

              {/* Expand hint or empty hint */}
              {dayCases.length > 0 ? (
                <button
                  className="absolute bottom-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity"
                  onClick={() => handleDayNumberClick(day, dateKey)}
                  title="展開查看全部"
                  data-testid={`button-expand-${dateKey}`}
                >
                  <Maximize2 className="h-3 w-3 text-muted-foreground" />
                </button>
              ) : (
                dayCases.length === 0 && isCurrentMonth && (
                  <div 
                    className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    onClick={() => onDateClick(day)}
                  >
                    <span className="text-xs text-muted-foreground">點擊新增</span>
                  </div>
                )
              )}
            </div>
          );
              })}
            </div>

            {!compact && lanes > 0 && (
              <div
                className={cn("absolute inset-x-0 top-[34px] grid gap-x-px pointer-events-none", hideWeekends ? "grid-cols-5" : "grid-cols-7")}
                style={{ gridAutoRows: `${BAR_H}px`, rowGap: `${BAR_GAP}px` }}
              >
                {segments.map((seg) => {
                  const l = seg.leave;
                  const type = l.leaveType || "休假";
                  const names = seg.group.map((x) => x.surveyorName).join("、");
                  const reasons = Array.from(new Set(seg.group.map((x) => x.reason).filter(Boolean))).join("、");
                  const sameDay = l.startDatetime.slice(0, 10) === l.endDatetime.slice(0, 10);
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => (seg.group.length > 1 ? handleDayNumberClick(weekDays[seg.start], format(weekDays[seg.start], "yyyy-MM-dd")) : showLeave(l))}
                      className={cn(
                        "pointer-events-auto text-xs px-1.5 flex items-center gap-1 overflow-hidden whitespace-nowrap text-left",
                        leaveBarClass(type),
                        seg.group.every((x) => isDim(x.surveyorName)) && "opacity-30",
                        seg.isStart ? "ml-1 rounded-l" : "border-l-0",
                        seg.isEnd ? "mr-1 rounded-r" : "border-r-0",
                      )}
                      style={{ gridColumn: `${seg.start + 1} / ${seg.end + 2}`, gridRow: seg.lane + 1 }}
                      title={`${type}：${names} ${leavePeriod(l)}${reasons ? `（${reasons}）` : ""}${seg.group.length > 1 ? "，點一下看當天明細" : ""}`}
                      data-testid={`leave-bar-${l.id}`}
                    >
                      {!seg.isStart && <span aria-hidden>‹</span>}
                      <span className="font-semibold">{type}</span>
                      <span className="truncate">
                        {names}
                        {sameDay && (l.startDatetime.slice(11) !== "08:00" || l.endDatetime.slice(11) !== "17:00") ? ` ${leavePeriod(l)}` : ""}
                        {reasons ? `・${reasons}` : ""}
                      </span>
                      {!seg.isEnd && <span aria-hidden className="ml-auto">›</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Surveyor legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 xl:pt-0 shrink-0">
        <span className="text-sm text-muted-foreground">測量員：</span>
        {surveyorsList.map((surveyor) => (
          <div key={surveyor.id} className="flex items-center gap-1">
            <div className={cn("w-3 h-3 rounded-sm border", surveyorColors[surveyor.name] || "bg-gray-100 dark:bg-gray-800 border-gray-200 dark:border-gray-700")} />
            <span className="text-xs">{surveyor.name}</span>
          </div>
        ))}
        <span className="text-sm text-muted-foreground ml-2">請假：</span>
        {LEAVE_TYPES.map((t) => (
          <div key={t} className="flex items-center gap-1">
            <div className={cn("w-5 h-3 rounded-sm", leaveBarClass(t))} />
            <span className="text-xs">{t}</span>
          </div>
        ))}
      </div>

      {rescheduleAlert}
      <AssistantLeavesDialog date={asstDay} onClose={() => setAsstDay(null)} surveyors={surveyorsList} />
      <WorkdayEditor open={editWorkdays} onOpenChange={setEditWorkdays} month={currentMonth} key={editWorkdays ? "open" : "closed"} />

      {/* 請假詳細（點月曆上的橫條） */}
      <Dialog open={leaveOpen} onOpenChange={(o) => !o && closeLeave()}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto" data-testid="dialog-leave-detail">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserX className="h-5 w-5" />
              {editingLeave ? `編輯${openLeave?.leaveType || "休假"}` : `${openLeave?.leaveType || "休假"}：${openLeave?.surveyorName ?? ""}`}
            </DialogTitle>
          </DialogHeader>
          {openLeave && (editingLeave ? (
            <LeaveForm
              open={editingLeave}
              editingLeave={openLeave}
              onDone={closeLeave}
              onCancel={() => setEditingLeave(false)}
            />
          ) : (
            <div className="space-y-3">
              <div className={cn("h-3 rounded", leaveBarClass(openLeave.leaveType))} />
              <dl className="grid grid-cols-[4rem_1fr] gap-y-2 text-sm">
                <dt className="text-muted-foreground">類型</dt>
                <dd className={cn("font-medium", leaveStyle(openLeave.leaveType).text)}>{openLeave.leaveType || "休假"}</dd>
                <dt className="text-muted-foreground">測量員</dt>
                <dd>{openLeave.surveyorName}</dd>
                <dt className="text-muted-foreground">開始</dt>
                <dd className="tabular-nums">{fmtDateTime(openLeave.startDatetime)}</dd>
                <dt className="text-muted-foreground">結束</dt>
                <dd className="tabular-nums">{fmtDateTime(openLeave.endDatetime)}</dd>
                <dt className="text-muted-foreground">說明</dt>
                <dd>{openLeave.reason || "—"}</dd>
              </dl>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={closeLeave}>關閉</Button>
                <Button onClick={() => setEditingLeave(true)} data-testid="button-edit-leave-detail">
                  <Pencil className="h-4 w-4 mr-1" />
                  編輯
                </Button>
              </div>
            </div>
          ))}
        </DialogContent>
      </Dialog>

      {/* Day Detail Dialog */}
      <Dialog open={!!detailDay} onOpenChange={(open) => !open && setDetailDay(null)}>
        <DialogContent className="max-w-lg max-h-[80vh] flex flex-col" data-testid="dialog-day-detail">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex items-center justify-between gap-2">
              <span>
                {detailDay && fmtDate(detailDay.date, { long: true, weekday: true })}
              </span>
              <Badge variant="secondary" className="font-normal text-sm">
                共 {detailCases.length} 件
              </Badge>
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-3 py-2 min-h-0">
            {detailLeaves.length > 0 && (
              <div className="flex items-start gap-2 p-2 rounded-lg bg-muted/50 border">
                <UserX className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="text-sm space-y-0.5">
                  {detailLeaves.map(l => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => { setDetailDay(null); showLeave(l); }}
                      className={cn("block text-left hover:underline", leaveStyle(l.leaveType).text)}
                    >
                      <span className="font-medium">{l.leaveType || "休假"}：</span>
                      {l.surveyorName}
                      <span className="text-xs text-muted-foreground"> {leavePeriod(l)}{l.reason ? `（${l.reason}）` : ""}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {detailCases.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                本日無排定案件
              </div>
            ) : (
              Object.entries(detailGrouped).map(([surveyor, surveyorCases]) => (
                <div key={surveyor} className="space-y-2">
                  <div className={cn(
                    "flex items-center gap-2 px-2 py-1 rounded-md text-sm font-semibold",
                    surveyorColors[surveyor]?.split(" ").slice(0, 4).join(" ") || "bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200"
                  )}>
                    <span>{surveyor}</span>
                    <span className="text-xs font-normal opacity-70">（{surveyorCases.length} 件）</span>
                  </div>
                  <div className="space-y-1 pl-2">
                    {surveyorCases.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => handleCaseClickFromDetail(c)}
                        className={cn(
                          "w-full text-left px-3 py-2 rounded-lg border hover:shadow-sm transition-shadow",
                          surveyorColors[surveyor] || "bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700"
                        )}
                        data-testid={`detail-case-${c.id}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-medium opacity-70">{detailDay && c.surveyDate < detailDay.dateKey ? "整天" : c.scheduledTime}</span>
                              {isMultiDay(c) && <Badge variant="outline" className="text-xs px-1 py-0 h-4 border-violet-400 text-violet-700 dark:text-violet-300">{dayTag(c, detailDay?.dateKey)}・{fmtCaseDate(c)}</Badge>}
                              <Badge variant="outline" className="text-xs px-1 py-0 h-4">{c.caseType}</Badge>
                              {isPostponed(c) && (
                                <Badge className="text-xs px-1 py-0 h-4 bg-amber-500 hover:bg-amber-500 text-white">{isPostponePending(c) ? "延期・未排日期" : `延期至 ${c.postponedToDate?.slice(5).replace("-", "/")}`}</Badge>
                              )}
                            </div>
                            <div className="text-sm font-medium mt-0.5 truncate">{c.landParcel}{subsOf(c).length > 0 && ` ＋${subsOf(c).length} 件連件`}</div>
                            {subsOf(c).length > 0 && (
                              <div className="text-xs opacity-70 truncate">{subsOf(c).map((x) => [x.caseNumber, x.landParcel].filter(Boolean).join(" ")).join("、")}</div>
                            )}
                            {(applicantText(c) || c.agent) && (
                              <div className="text-xs opacity-60 mt-0.5">
                                {applicantText(c)}
                                {c.agent && <span>{applicantText(c) ? "・" : ""}代理人 {c.agent}</span>}
                              </div>
                            )}
                          </div>
                          <Pencil className="h-3.5 w-3.5 opacity-40 shrink-0 mt-0.5" />
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="shrink-0 pt-3 border-t">
            <Button onClick={handleAddFromDetail} className="w-full" data-testid="button-detail-add-case">
              <Plus className="h-4 w-4 mr-2" />
              新增本日案件
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Case chip with fixed-position hover tooltip ───────────────────────────────
export function CaseChip({
  surveyCase: c,
  colorClass,
  dimmed,
  onClick,
  wrap,
  draggable,
  day,
  asHelper,
}: {
  surveyCase: SurveyCase;
  colorClass: string;
  dimmed: boolean;
  onClick: () => void;
  wrap?: boolean;   // 排班表：內容換行完整顯示，不截斷
  draggable?: boolean;   // 可拖到別的日期（或排班表的別的時段）改期
  day?: string;   // 畫在哪一天（多日作業標「第 2/3 天」）
  asHelper?: boolean;   // 排班表協辦者那一列：虛線框、標「協辦・主辦是誰」，不能從這裡拖曳
}) {
  const [tooltipStyle, setTooltipStyle] = useState<React.CSSProperties | null>(null);
  const { dayTag } = useCaseDays();
  const tag = dayTag(c, day), cont = !!day && isMultiDay(c) && day > c.surveyDate;   // cont：多日作業接續的日子

  const handleMouseEnter = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const tooltipWidth = 280;

    let left = rect.left;
    // If tooltip would overflow right edge, flip to left-align from right side
    if (left + tooltipWidth > viewportWidth - 16) {
      left = viewportWidth - tooltipWidth - 16;
    }

    const top = rect.bottom + 6;

    setTooltipStyle({ position: "fixed", left, top, width: tooltipWidth, zIndex: 9999 });
  };

  const handleMouseLeave = () => setTooltipStyle(null);

  return (
    <div className="relative">
      <button
        onClick={onClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        draggable={draggable && !asHelper && !isPostponed(c)}
        onDragStart={(e) => { setTooltipStyle(null); e.dataTransfer.setData(DRAG_TYPE, c.id); if (day) e.dataTransfer.setData(DRAG_DAY, day); e.dataTransfer.effectAllowed = "move"; }}
        className={cn(
          "w-full text-left text-xs px-1.5 py-0.5 rounded border hover-elevate",
          wrap ? "whitespace-normal break-words leading-snug" : "truncate",
          colorClass,
          dimmed && "opacity-40",
          isPostponed(c) && !isPostponePending(c) && "line-through opacity-50",
          isPostponePending(c) && "ring-1 ring-amber-500",
          asHelper && "border-dashed opacity-80",
        )}
        data-testid={asHelper ? `case-help-${c.id}` : `case-${c.id}`}
      >
        {asHelper && <span className="font-semibold mr-1">協辦・{c.surveyor}</span>}
        {isPostponed(c) && <span className="no-underline font-semibold text-amber-700 dark:text-amber-400 mr-1">{isPostponePending(c) ? "延期未排" : "延期"}</span>}
        {tag && <span className="font-semibold text-violet-700 dark:text-violet-300 mr-1" data-testid={`multi-tag-${c.id}`}>{tag}</span>}
        {cont ? "" : `${c.scheduledTime} `}{c.caseType} {c.landParcel}
        {subsOf(c).length > 0 && <span className="font-semibold ml-0.5">＋{subsOf(c).length}</span>}
        {c.agent && <span className="opacity-70">・{c.agent}</span>}
        {!asHelper && helpersOf(c).length > 0 && (
          <span className="ml-1 inline-block rounded-full bg-white/70 dark:bg-black/30 px-1.5 font-semibold no-underline" title={`協辦：${helpersOf(c).join("、")}`} data-testid={`helpers-${c.id}`}>
            協 {helpersOf(c).join("、")}
          </span>
        )}
      </button>

      {/* Fixed-position tooltip — renders above all UI elements */}
      {tooltipStyle && (
        <div
          style={tooltipStyle}
          className="pointer-events-none rounded-lg border bg-popover text-popover-foreground shadow-xl px-4 py-3 text-sm"
        >
          <div className="font-semibold text-base mb-2 leading-snug">{c.landParcel}</div>
          <div className="space-y-1 text-muted-foreground">
            <div className="flex gap-3">
              <span className="shrink-0 w-12">時間</span>
              <span className="text-foreground font-medium">{isMultiDay(c) ? `${fmtCaseDate(c)}（第一天 ${c.scheduledTime} 起，${dayTag(c).replace("多日 ", "共 ")}）` : c.scheduledTime}</span>
            </div>
            <div className="flex gap-3">
              <span className="shrink-0 w-12">類型</span>
              <span className="text-foreground">{c.caseType}</span>
            </div>
            <div className="flex gap-3">
              <span className="shrink-0 w-12">測量員</span>
              <span className="text-foreground">{c.surveyor}{helpersOf(c).length > 0 && <>（協辦 {helpersOf(c).join("、")}）</>}</span>
            </div>
            {subsOf(c).length > 0 && (
              <div className="flex gap-3">
                <span className="shrink-0 w-12">連件</span>
                <span className="text-foreground">{subsOf(c).map((x) => [x.caseNumber, x.caseType, x.landParcel].filter(Boolean).join(" ")).join("、")}</span>
              </div>
            )}
            {applicantText(c) && (
              <div className="flex gap-3">
                <span className="shrink-0 w-12">申請人</span>
                <span className="text-foreground">{applicantText(c)}</span>
              </div>
            )}
            {c.agent && (
              <div className="flex gap-3">
                <span className="shrink-0 w-12">代理人</span>
                <span className="text-foreground">{c.agent}</span>
              </div>
            )}
            {c.caseNumber && (
              <div className="flex gap-3 mt-2 pt-2 border-t border-border/50">
                <span className="shrink-0 w-12 text-xs text-muted-foreground/60">字號</span>
                <span className="text-xs text-muted-foreground/80 break-all">{c.caseNumber}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 日期旁的節日標籤：國定假日紅橘漸層、調整的休假琥珀漸層、補班藍色、週末「週六／週日」
function DayBadge({ info, weekday, dim, testId }: { info: WorkdayInfo; weekday: number; dim: boolean; testId: string }) {
  if (info.kind === "work") return null;
  if (info.kind === "weekend") {
    return (
      <span className={cn("mx-1 font-serif font-bold text-sm tracking-[0.2em]", dim ? "text-red-400/50" : "text-red-500/80 dark:text-red-400/80")} data-testid={testId}>
        {weekday === 6 ? "週六" : "週日"}
      </span>
    );
  }
  const tone = info.kind === "holiday"
    ? "from-rose-600 via-red-500 to-orange-400 shadow-red-500/30"
    : info.kind === "off"
      ? "from-amber-500 to-orange-500 shadow-amber-500/30"
      : "from-sky-500 to-cyan-400 shadow-sky-500/30";
  return (
    <span
      className={cn(
        "mx-1 inline-flex items-center gap-1 min-w-0 rounded-full bg-gradient-to-r px-2 py-0.5 text-white text-[13px] font-bold font-serif tracking-wide shadow-sm",
        tone,
        dim && "opacity-50",
      )}
      title={info.label}
      data-testid={testId}
    >
      {info.kind === "makeup" ? <Briefcase className="h-3 w-3 shrink-0" /> : <Sparkles className="h-3 w-3 shrink-0" />}
      <span className="truncate">{info.label.replace(/（.*）$/, "")}</span>
      {/（補假）$/.test(info.label) && <span className="text-[10px] font-normal opacity-90 shrink-0" title="補假">補</span>}
    </span>
  );
}

// 精簡模式的一天：每位有案件或請假的測量員一行，顯示各案件的時間與請假類別；點一下開當天明細
const LEAVE_SHORT: Record<string, string> = { "休假": "休", "出差／上課": "差", "出差": "差", "上課": "課" };
function CompactDay({ cases, day, leaves, surveyors, colors, dimmed, onOpen, isDim, twoCols, testId }: {
  cases: SurveyCase[];
  day: string;
  leaves: SurveyorLeave[];
  surveyors: Surveyor[];
  colors: Record<string, string>;
  dimmed: boolean;
  onOpen: () => void;
  isDim?: (name: string) => boolean;
  twoCols?: boolean;   // 只顯示平日（每格較寬）時，大螢幕排成兩欄
  testId: string;
}) {
  const names = surveyors.map((s) => s.name);
  const who = Array.from(new Set([...cases.flatMap((c) => [c.surveyor, ...helpersOf(c)]), ...leaves.map((l) => l.surveyorName)]))
    .sort((a, b) => (names.indexOf(a) + 1 || 999) - (names.indexOf(b) + 1 || 999));
  if (!who.length) return null;
  return (
    <div className={cn("grid grid-cols-1 gap-x-2 content-start", twoCols && "2xl:grid-cols-2", dimmed && "opacity-40")} data-testid={testId}>
      {who.map((name) => {
        const list = cases.filter((c) => involves(c, name)).sort((a, b) => (a.scheduledTime || "").localeCompare(b.scheduledTime || ""));
        const active = list.filter((c) => !isPostponed(c));
        const lv = leaves.filter((l) => l.surveyorName === name);
        return (
          <button
            key={name}
            type="button"
            onClick={onOpen}
            className={cn("w-full min-w-0 flex items-center gap-1 text-xs leading-[18px] rounded px-0.5 hover:bg-muted text-left", isDim?.(name) && "opacity-30")}
            title={[
              ...list.map((c) => `${c.surveyDate < day ? "整天" : c.scheduledTime} ${c.caseType} ${c.landParcel}${isMultiDay(c) ? `（多日 ${fmtCaseDate(c)}）` : ""}${isPostponed(c) ? "（延期）" : ""}${isHelperOf(c, name) ? `（協辦，主辦 ${c.surveyor}）` : helpersOf(c).length ? `（協辦 ${helpersOf(c).join("、")}）` : ""}`),
              ...lv.map((l) => `${l.leaveType || "休假"} ${leavePeriod(l)}${l.reason ? `（${l.reason}）` : ""}`),
            ].join("\n")}
          >
            <span className={cn("w-2.5 h-2.5 rounded-sm border shrink-0", colors[name])} />
            <span className="font-medium truncate shrink min-w-0">{name}</span>
            {lv.map((l) => (
              <span key={l.id} className={cn("shrink-0 rounded px-1 text-[10px] font-semibold leading-4", leaveBarClass(l.leaveType))}>
                {LEAVE_SHORT[l.leaveType || "休假"] || "休"}
              </span>
            ))}
            <span className="ml-auto flex gap-0.5 shrink-0">
              {active.map((c) => (
                <span key={c.id} className={cn("rounded border px-1 text-[10px] tabular-nums leading-4", colors[name], isHelperOf(c, name) && "border-dashed")}>
                  {isHelperOf(c, name) && "協"}{c.surveyDate < day ? "整天" : (c.scheduledTime.match(/(\d{1,2}):(\d{2})/)?.[0] ?? c.scheduledTime).replace(/^0/, "")}{isMultiDay(c) && c.surveyDate === day ? "→" : ""}
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
