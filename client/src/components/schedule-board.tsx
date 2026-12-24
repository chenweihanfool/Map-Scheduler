import { useEffect, useMemo, useState } from "react";
import { assistantLeavesOn, assistantStatus, assistantWarning, useAssistants } from "@/lib/assistants";
import { useToday, useOnDayChange } from "@/lib/use-today";
import { useQuery } from "@tanstack/react-query";
import { addDays, format, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CaseChip } from "@/components/calendar-view";
import { leaveBarClass } from "@/components/leave-form";
import { useWorkdays } from "@/hooks/use-workdays";
import { useReschedule, DRAG_TYPE, dropStartDate } from "@/lib/reschedule";
import { useCaseDays } from "@/lib/multiday";
import { useSurveyorVisibility } from "@/lib/surveyor-visibility";
import { SurveyorVisibilityMenu } from "@/components/surveyor-visibility-menu";
import { surveyorColorStyle } from "@/lib/surveyor-colors";
import { fmtDate } from "@/lib/date-style";
import { hourOf } from "@/lib/recommend-date";
import { isPostponed, occupiesHalf, helpersOf, isHelperOf, type SurveyCase, type Surveyor, type SurveyorLeave } from "@shared/schema";

interface ScheduleBoardProps {
  cases: SurveyCase[];               // 已依測量員／類型篩選
  surveyorFilter?: string;
  dimPastCases?: boolean;
  onCaseClick: (c: SurveyCase) => void;
  onAdd: (date: Date, surveyor: string, time: string) => void;
}

type Half = "am" | "pm";
const HALVES: { key: Half; label: string; time: string; from: string; to: string }[] = [
  { key: "am", label: "上午", time: "09:00", from: "08:00", to: "12:00" },
  { key: "pm", label: "下午", time: "14:00", from: "13:00", to: "17:00" },
];
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const SPAN_KEY = "ms-board-weeks";

const readSpan = () => { try { return localStorage.getItem(SPAN_KEY) === "1" ? 1 : 2; } catch { return 2; } };
const halfOf = (c: SurveyCase): Half => ((hourOf(c.scheduledTime) ?? 9) < 12 ? "am" : "pm");

// 排班表：每位測量員一列、每個工作日一欄，每格分上午／下午，請假整段畫上斜紋。
// 一次看一或兩週，方便看出誰哪天哪個時段有空
export function ScheduleBoard({ cases, surveyorFilter, dimPastCases, onCaseClick, onAdd }: ScheduleBoardProps) {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }));
  // 換日後進入新的一週時，原本停在「本週」的排班表跟著換到新的一週
  useOnDayChange((now, prev) => {
    const wk = (d: string) => format(startOfWeek(new Date(`${d}T00:00:00`), { weekStartsOn: 1 }), "yyyy-MM-dd");
    setWeekStart((w) => (format(w, "yyyy-MM-dd") === wk(prev) ? new Date(`${wk(now)}T00:00:00`) : w));
  });
  const [span, setSpan] = useState<1 | 2>(readSpan);
  const { info: dayInfo } = useWorkdays();
  const { workDates, onDay } = useCaseDays();
  const { assistants, leaves: asstLeaves } = useAssistants();
  // 拖曳改期：拖到別的日期、上下午或別位測量員；同一半天內移動時保留原時間
  const { move, alert: rescheduleAlert } = useReschedule();
  const [dropKey, setDropKey] = useState<string | null>(null);
  const { data: surveyors = [] } = useQuery<Surveyor[]>({ queryKey: ["/api/surveyors"] });
  const { data: leaves = [] } = useQuery<SurveyorLeave[]>({ queryKey: ["/api/leaves"] });

  // 首頁快捷鍵 ←／→／T 送來的換週指令（0 = 回本週）
  useEffect(() => {
    const onNav = (e: Event) => {
      const step = (e as CustomEvent<number>).detail;
      setWeekStart((w) => (step === 0 ? startOfWeek(new Date(), { weekStartsOn: 1 }) : addDays(w, step * 7)));
    };
    window.addEventListener("ms-board-nav", onNav);
    return () => window.removeEventListener("ms-board-nav", onNav);
  }, []);

  const changeSpan = (n: 1 | 2) => { setSpan(n); try { localStorage.setItem(SPAN_KEY, String(n)); } catch { /* 只影響這次 */ } };

  // 週一到週五；週末只有補班或有排案件／請假時才顯示
  const days = useMemo(() => {
    const out: Date[] = [];
    for (let i = 0; i < span * 7; i++) {
      const d = addDays(weekStart, i), key = format(d, "yyyy-MM-dd"), dow = d.getDay();
      if (dow !== 0 && dow !== 6) { out.push(d); continue; }
      if (dayInfo(key).workday || cases.some((c) => onDay(c, key) && !isPostponed(c))) out.push(d);
    }
    return out;
  }, [weekStart, span, dayInfo, cases, onDay]);
  const keys = days.map((d) => format(d, "yyyy-MM-dd"));

  // 使用者設定隱藏的測量員不列；淡化的整列變淡（篩選那位時照常顯示）
  const { visOf } = useSurveyorVisibility();
  const rows = useMemo(
    () => surveyors.map((s, i) => ({ s, i }))
      .filter(({ s }) => !surveyorFilter || surveyorFilter === "all" || s.name === surveyorFilter)
      .filter(({ s }) => surveyorFilter === s.name || visOf(s.name) !== "hide"),
    [surveyors, surveyorFilter, visOf],
  );
  // 最下面「助理請假」列只放非固定助理（搭配的測量員已不在名單上的也放這裡）
  const bottomAsst = assistants.filter((a) => !a.surveyorId || !surveyors.some((s) => s.id === a.surveyorId));
  const dimRow = (name: string) => surveyorFilter !== name && visOf(name) === "dim";

  // 測量員|日期|上下午 → 案件
  const slots = useMemo(() => {
    const m = new Map<string, SurveyCase[]>();
    const inRange = new Set(keys);
    // 多日作業：第一天從排件時間那半天起，之後每個工作天的上午、下午都放
    cases.forEach((c) => {
      workDates(c).forEach((d) => {
        if (!inRange.has(d)) return;
        HALVES.forEach((h) => {
          if (!occupiesHalf(c, d, h.key)) return;
          // 協辦的人那一列也放（那個時段他也有事）
          for (const who of [c.surveyor, ...helpersOf(c)]) {
            const k = `${who}|${d}|${h.key}`;
            m.set(k, [...(m.get(k) || []), c]);
          }
        });
      });
    });
    m.forEach((list) => list.sort((a, b) => (a.scheduledTime || "").localeCompare(b.scheduledTime || "")));
    return m;
  }, [cases, keys.join(), workDates]);

  const leaveAt = (surveyor: string, date: string, h: (typeof HALVES)[number]) =>
    leaves.filter((l) => l.surveyorName === surveyor && l.startDatetime < `${date} ${h.to}` && l.endDatetime > `${date} ${h.from}`);

  const today = useToday();
  // 當天件數：協辦的同一件只算一次
  const countOf = (date: string, half: Half) =>
    new Set(rows.flatMap(({ s }) => (slots.get(`${s.name}|${date}|${half}`) || []).filter((c) => !isPostponed(c)).map((c) => c.id))).size;
  // 這段期間的件數：多日作業佔好幾格，只算一件
  const rangeCount = (name: string) =>
    new Set(keys.flatMap((k) => HALVES.flatMap((h) => (slots.get(`${name}|${k}|${h.key}`) || []).filter((c) => !isPostponed(c)).map((c) => c.id)))).size;

  const gridCols = `7.5rem repeat(${days.length}, minmax(0, 1fr))`;

  return (
    <div className="space-y-2 xl:flex-1 xl:min-h-0 xl:flex xl:flex-col" data-testid="schedule-board">
      <div className="flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => setWeekStart(addDays(weekStart, -7))} data-testid="button-board-prev" aria-label="上一週">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <h2 className="text-lg font-semibold tabular-nums min-w-[220px] text-center" data-testid="text-board-range">
            {fmtDate(days[0] ?? weekStart)} – {fmtDate(days[days.length - 1] ?? addDays(weekStart, 4)).replace(/^\d+\//, "")}
          </h2>
          <Button variant="outline" size="icon" onClick={() => setWeekStart(addDays(weekStart, 7))} data-testid="button-board-next" aria-label="下一週">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border p-0.5">
            {([1, 2] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => changeSpan(n)}
                className={cn("px-3 py-1 text-sm rounded", span === n ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
                data-testid={`button-board-span-${n}`}
              >
                {n === 1 ? "一週" : "兩週"}
              </button>
            ))}
          </div>
          <SurveyorVisibilityMenu />
          <Button variant="outline" onClick={() => setWeekStart(startOfWeek(new Date(), { weekStartsOn: 1 }))} data-testid="button-board-today">本週</Button>
        </div>
      </div>

      <div className="rounded-lg border overflow-auto xl:flex-1 xl:min-h-0 thin-scroll">
        <div
          className="grid min-w-[900px] content-start bg-border gap-px"
          // 每列依內容自動長高，完整顯示每格內容；表格放不下時在表格內捲動
          style={{ gridTemplateColumns: gridCols, gridTemplateRows: `auto repeat(${rows.length * 2}, minmax(38px, auto))${assistants.length ? " auto" : ""} auto` }}
        >
          {/* 表頭：日期 */}
          <div className="bg-muted sticky left-0 z-20 px-2 py-1.5 text-xs text-muted-foreground flex items-end">測量員</div>
          {days.map((d, j) => {
            const k = keys[j], w = dayInfo(k), weekBreak = j > 0 && d.getDay() < days[j - 1].getDay();
            return (
              <div
                key={k}
                className={cn(
                  "bg-muted px-1.5 py-1 text-center sticky top-0 z-10",
                  (k === today) && "bg-sky-100 dark:bg-sky-950",
                  weekBreak && "border-l-4 border-l-border",
                )}
              >
                <div className={cn("text-sm font-semibold tabular-nums", !w.workday && "text-red-600 dark:text-red-400", (k === today) && "text-primary")}>
                  {format(d, "M/d")}（{WEEK[d.getDay()]}）
                </div>
                <div className="text-[11px] leading-4 h-4 truncate text-red-600 dark:text-red-400">
                  {w.label || ((k === today) ? <span className="text-primary font-medium">今天</span> : "")}
                </div>
              </div>
            );
          })}

          {/* 每位測量員兩列（上午、下午），同一排的上午／下午線對齊；列高依內容自動長高 */}
          {rows.map(({ s, i }, ri) => {
            const color = surveyorColorStyle(s, i);
            const rowBase = 2 + ri * 2;   // 第 1 列是表頭
            return [
              <div
                key={`h-${s.id}`}
                className={cn("sticky left-0 z-10 px-2 py-1.5 flex flex-col justify-center border-l-4", color.card, dimRow(s.name) && "opacity-40")}
                style={{ gridColumn: 1, gridRow: `${rowBase} / span 2` }}
                data-testid={`board-row-${s.id}`}
              >
                <div className="font-medium text-sm truncate">{s.name}</div>
                <div className="text-[11px] text-muted-foreground truncate">{s.businessAttribute}・{rangeCount(s.name)} 件</div>
              </div>,
              ...days.flatMap((d, j) => {
                const k = keys[j], w = dayInfo(k), past = k < today, weekBreak = j > 0 && d.getDay() < days[j - 1].getDay();
                return HALVES.map((h, hi) => {
                  const list = slots.get(`${s.name}|${k}|${h.key}`) || [];
                  const lv = leaveAt(s.name, k, h);
                  const free = !list.some((c) => !isPostponed(c)) && !lv.length && w.workday;
                  const asstChip = (() => {
                        // v2.45.0 固定助理請假直接放在搭配的測量員（組長）這格供參；都請假時再列出可找的非固定助理
                        const st = assistants.length ? assistantStatus(s, k, h.key, assistants, asstLeaves) : null;
                        if (!st || (!st.fixedOff.length && !(st.warn && w.workday))) return null;
                        const own = assistantLeavesOn(asstLeaves, k, h.key).filter((l) => st.fixedOff.some((a) => a.id === l.assistantId));
                        const tip = [
                          ...own.map((l) => `${l.assistantName} ${l.leaveType || "休假"} ${l.startDatetime} ~ ${l.endDatetime}${l.reason ? `（${l.reason}）` : ""}`),
                          ...(st.warn && w.workday ? [assistantWarning(s.name, st, h.key)] : []),
                        ].join("\n");
                        return (
                          <div className="text-[11px] px-1.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-medium break-words" title={tip} data-testid={`board-asst-${s.name}-${k}-${h.key}`}>
                            {st.fixedOff.length ? `助理 ${st.fixedOff.map((a) => a.name).join("、")} 休` : "助理休"}
                            {st.warn && w.workday && st.floatAvail.length ? `・可找 ${st.floatAvail.map((a) => a.name).join("、")}` : ""}
                          </div>
                        );
                  })();
                  return (
                    <div
                      key={`${s.id}-${k}-${h.key}`}
                      style={{ gridColumn: j + 2, gridRow: rowBase + hi }}
                      className={cn(
                        "relative group bg-background px-1 py-0.5 space-y-0.5",
                        !w.workday && "bg-[repeating-linear-gradient(135deg,rgb(239_68_68/0.06)_0_6px,transparent_6px_12px)]",
                        (k === today) && "bg-sky-50 dark:bg-sky-950/60",
                        weekBreak && "border-l-4 border-l-border",
                        hi === 1 && "-mt-px border-t border-dashed border-border",   // 上下午之間用虛線，測量員之間是實線
                        dimRow(s.name) && "[&>*]:opacity-30",
                        dropKey === `${s.name}|${k}|${h.key}` && "ring-2 ring-inset ring-primary bg-primary/10",
                      )}
                      data-testid={`board-${s.name}-${k}-${h.key}`}
                      onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; const dk = `${s.name}|${k}|${h.key}`; if (dropKey !== dk) setDropKey(dk); } }}
                      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropKey(null); }}
                      onDrop={(e) => {
                        e.preventDefault(); setDropKey(null);
                        const c = cases.find((x) => x.id === e.dataTransfer.getData(DRAG_TYPE));
                        if (c) move(c, { date: dropStartDate(c, e, k), surveyor: s.name, time: halfOf(c) === h.key ? c.scheduledTime : h.time });
                      }}
                    >
                      {!list.length && !lv.length && !asstChip && <span className="absolute right-1 top-0.5 text-[10px] text-muted-foreground/50 pointer-events-none">{h.label}</span>}
                      {asstChip}
                      {lv.map((l) => (
                        <div
                          key={l.id}
                          className={cn("text-[11px] px-1.5 rounded font-medium break-words", leaveBarClass(l.leaveType))}
                          title={`${l.leaveType || "休假"}：${l.surveyorName} ${l.startDatetime} ~ ${l.endDatetime}${l.reason ? `（${l.reason}）` : ""}`}
                        >
                          {l.leaveType || "休假"}{l.reason && l.reason !== (l.leaveType || "休假") ? `・${l.reason}` : ""}
                        </div>
                      ))}
                      {list.map((c) => (
                        <CaseChip key={c.id} surveyCase={c} colorClass={color.chip} dimmed={!!dimPastCases && past} onClick={() => onCaseClick(c)} wrap draggable day={k} asHelper={isHelperOf(c, s.name)} />
                      ))}
                      {free && !past && (
                        <button
                          type="button"
                          onClick={() => onAdd(d, s.name, h.time)}
                          className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-xs text-muted-foreground"
                          title={`新增 ${s.name} ${format(d, "M/d")} ${h.label} 的案件`}
                          data-testid={`board-add-${s.name}-${k}-${h.key}`}
                        >
                          <Plus className="h-3.5 w-3.5 mr-0.5" />{h.label}空檔
                        </button>
                      )}
                    </div>
                  );
                });
              }),
            ];
          })}

          {/* 助理請假（給排件參考）：固定助理已放在搭配的測量員那一列，這裡只列非固定助理
              （以及搭配的測量員沒顯示在表上的固定助理） */}
          {bottomAsst.length > 0 && [
            <div key="asst-h" className="bg-muted/60 sticky left-0 z-10 px-2 py-1 text-xs text-muted-foreground" style={{ gridColumn: 1, gridRow: rows.length * 2 + 2 }}>助理請假</div>,
            ...days.map((d, j) => {
              const k = keys[j], weekBreak = j > 0 && d.getDay() < days[j - 1].getDay();
              const list = HALVES.map((h) => ({ h, names: assistantLeavesOn(asstLeaves, k, h.key).filter((l) => bottomAsst.some((a) => a.id === l.assistantId)).map((l) => l.assistantName) }));
              return (
                <div key={`asst-${k}`} style={{ gridColumn: j + 2, gridRow: rows.length * 2 + 2 }} className={cn("bg-muted/40 px-1.5 py-1 text-[11px] leading-4 space-y-0.5", weekBreak && "border-l-4 border-l-border")} data-testid={`board-asst-row-${k}`}>
                  {list.every((x) => !x.names.length) ? <span className="text-muted-foreground/60">—</span> : list.map(({ h, names }) => names.length ? (
                    <div key={h.key}><span className="text-muted-foreground">{h.label}</span> {Array.from(new Set(names)).map((n) => {
                      const a = assistants.find((x) => x.name === n), partner = a?.surveyorId ? surveyors.find((s) => s.id === a.surveyorId)?.name : null;
                      return <span key={n} className="mr-1">{n}<span className="text-muted-foreground">{partner ? `(${partner})` : "(非固定)"}</span></span>;
                    })}</div>
                  ) : null)}
                </div>
              );
            }),
          ]}

          {/* 每天合計 */}
          <div className="bg-muted sticky left-0 z-10 px-2 py-1 text-xs text-muted-foreground" style={{ gridColumn: 1, gridRow: rows.length * 2 + 2 + (bottomAsst.length ? 1 : 0) }}>每日合計</div>
          {days.map((d, j) => {
            const k = keys[j], am = countOf(k, "am"), pm = countOf(k, "pm"), weekBreak = j > 0 && d.getDay() < days[j - 1].getDay();
            return (
              <div key={`t-${k}`} style={{ gridColumn: j + 2, gridRow: rows.length * 2 + 2 + (bottomAsst.length ? 1 : 0) }} className={cn("bg-muted px-1.5 py-1 text-center text-xs tabular-nums text-muted-foreground", weekBreak && "border-l-4 border-l-border")}>
                {am + pm ? <>上 <b className="text-foreground">{am}</b>・下 <b className="text-foreground">{pm}</b></> : "—"}
              </div>
            );
          })}
        </div>
      </div>
      {rescheduleAlert}
    </div>
  );
}
