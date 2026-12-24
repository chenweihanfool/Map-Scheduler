import { useEffect, useMemo, useState } from "react";
import { addDays, addMonths, endOfMonth, format, isSameMonth, startOfMonth, startOfWeek } from "date-fns";
import { CalendarOff, Check, ChevronLeft, ChevronRight, Plane, UserRound, AlertTriangle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useWorkdays } from "@/hooks/use-workdays";
import { useToast } from "@/hooks/use-toast";
import { invalidateLeaves, LEAVE_STYLES } from "@/components/leave-form";
import { cn } from "@/lib/utils";
import { LEAVE_TYPES, type Assistant, type AssistantLeave, type LeaveType, type Surveyor, type SurveyorLeave } from "@shared/schema";

// v2.40.0 手機版請假登記：整頁一步一步來（誰 → 類型 → 說明 → 日期），不用小視窗與角落的關閉叉叉。
// 日期用月曆多選，連續的日子自動合成一段（中間只隔週末、假日也算連續），伺服器也會再把連續的請假合併。

export type Person = { kind: "surveyor" | "assistant"; id: string; name: string };
type Period = "全天" | "上午" | "下午" | "其他";
// v2.45.0「其他時間」：自己選開始、結束時間
const PERIOD_TIME: Record<Exclude<Period, "其他">, [string, string]> = { "全天": ["08:00", "17:00"], "上午": ["08:00", "12:00"], "下午": ["13:00", "17:00"] };
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const STEPS = ["誰要登記", "類型", "說明", "日期"] as const;
const REASONS: Record<LeaveType, string[]> = {
  "休假": ["特休", "事假", "病假", "補休", "家庭照顧"],
  "出差／上課": ["開會", "上課", "講習", "研習", "出差"],
};
const iso = (d: Date) => format(d, "yyyy-MM-dd");
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

type Conflict = { id: string; caseNumber: string; surveyDate: string; scheduledTime: string; landParcel: string };

// 把選到的日子分段：相鄰，或中間只隔非工作日，就算同一段
export function groupRuns(dates: string[], isWorkday: (d: string) => boolean): string[][] {
  const sorted = Array.from(new Set(dates)).sort();
  const runs: string[][] = [];
  for (const d of sorted) {
    const run = runs[runs.length - 1];
    if (run) {
      let gapOk = true;
      for (let x = iso(addDays(new Date(`${run[run.length - 1]}T00:00:00`), 1)); x < d; x = iso(addDays(new Date(`${x}T00:00:00`), 1))) {
        if (isWorkday(x)) { gapOk = false; break; }
      }
      if (gapOk) { run.push(d); continue; }
    }
    runs.push([d]);
  }
  return runs;
}

export function MobileLeaveWizard({ open, onClose, me, today }: { open: boolean; onClose: () => void; me: Person | null; today: string }) {
  const { toast } = useToast();
  const { info: dayInfo } = useWorkdays();
  const { data: surveyors = [] } = useQuery<Surveyor[]>({ queryKey: ["/api/surveyors"], enabled: open });
  const { data: assistants = [] } = useQuery<Assistant[]>({ queryKey: ["/api/assistants"], enabled: open });
  const { data: leaves = [] } = useQuery<SurveyorLeave[]>({ queryKey: ["/api/leaves"], enabled: open });
  const { data: asstLeaves = [] } = useQuery<AssistantLeave[]>({ queryKey: ["/api/assistant-leaves"], enabled: open });

  const [step, setStep] = useState(0);
  const [person, setPerson] = useState<Person | null>(me);
  const [choosing, setChoosing] = useState(!me);   // 顯示人員清單（預設只顯示自己，點「換人」才展開）
  const [type, setType] = useState<LeaveType | null>(null);
  const [reason, setReason] = useState("");
  const [dates, setDates] = useState<string[]>([]);
  const [period, setPeriod] = useState<Period>("全天");
  const [custom, setCustom] = useState<[string, string]>(["09:00", "11:00"]);
  const [month, setMonth] = useState(() => new Date(`${today}T00:00:00`));
  const [saving, setSaving] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // 每次打開都從頭開始，預設是自己
  useEffect(() => {
    if (!open) return;
    setStep(0); setPerson(me); setChoosing(!me); setType(null); setReason(""); setDates([]); setPeriod("全天"); setCustom(["09:00", "11:00"]);
    setMonth(new Date(`${today}T00:00:00`)); setConflicts(null); setDone(null); setSaving(false);
  }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps

  // 打開時鎖住背景捲動
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const monthDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), { weekStartsOn: 0 }), out: Date[] = [];
    for (let d = start; d <= endOfMonth(month) || out.length % 7; d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  // 這個人已經登記過的日子（月曆上標出來，避免重複登記）
  const takenOn = (d: string) => {
    if (!person) return false;
    const list = person.kind === "surveyor"
      ? leaves.filter((l) => l.surveyorName === person.name)
      : asstLeaves.filter((l) => l.assistantId === person.id);
    return list.some((l) => l.startDatetime.slice(0, 10) <= d && l.endDatetime.slice(0, 10) >= d);
  };

  const runs = useMemo(() => groupRuns(dates, (d) => dayInfo(d).workday), [dates, dayInfo]);
  // 半天假每天各一筆；全天的連續日子合成一段
  const segments = period === "全天" ? runs : runs.flat().map((d) => [d]);
  const summary = runs.map((r) => (r.length > 1 ? `${md(r[0])}–${md(r[r.length - 1])}` : md(r[0]))).join("、");
  const workdayCount = dates.filter((d) => dayInfo(d).workday).length;
  const [st, et] = period === "其他" ? custom : PERIOD_TIME[period];
  const customBad = period === "其他" && !(st && et && st < et);
  const periodLabel = period === "全天" ? "" : period === "其他" ? `（${st}–${et}）` : `（${period}）`;

  if (!open) return null;

  const toggleDate = (d: string) => setDates((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]));

  const send = async (force: boolean) => {
    if (!person || !type) return;
    if (customBad) return;
    setSaving(true);
    const isAsst = person.kind === "assistant";
    let sent = 0;
    try {
      const found: Conflict[] = [];
      const pending: string[][] = [];
      for (const seg of segments) {
        const body = isAsst
          ? { assistantId: person.id, assistantName: person.name, leaveType: type, startDatetime: `${seg[0]} ${st}`, endDatetime: `${seg[seg.length - 1]} ${et}`, reason: reason.trim() || null }
          : { surveyorId: person.id, surveyorName: person.name, leaveType: type, startDatetime: `${seg[0]} ${st}`, endDatetime: `${seg[seg.length - 1]} ${et}`, reason: reason.trim() || null };
        const url = isAsst ? "/api/assistant-leaves" : `/api/leaves${force ? "?force=true" : ""}`;
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (r.ok) { sent++; continue; }
        const j = await r.json().catch(() => ({}));
        if (r.status === 409 && j.error === "CONFLICT") { found.push(...(j.conflicts as Conflict[])); pending.push(seg); continue; }
        throw new Error(j.error || "登記失敗");
      }
      if (found.length) {
        // 已經成功的日子先拿掉，只留有排定案件的那幾段等確認
        setDates(pending.flat());
        setConflicts(found);
        return;
      }
      setConflicts(null);
      setDone(`${person.name}・${type}・${summary}${periodLabel}`);
      toast({ title: `${type}已登記`, description: `${person.name} ${summary}` });
    } catch (e) {
      toast({ title: "登記失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setSaving(false);
      if (sent) invalidateLeaves();
    }
  };

  const canNext = step === 0 ? !!person : step === 1 ? !!type : step === 2 ? true : dates.length > 0 && !customBad;
  const next = () => { if (step < 3) setStep(step + 1); else void send(false); };
  const back = () => { if (conflicts) setConflicts(null); else if (step > 0) setStep(step - 1); else onClose(); };

  const PersonBtn = ({ p, sub }: { p: Person; sub?: string }) => {
    const sel = person?.kind === p.kind && person.id === p.id;
    return (
      <button
        type="button"
        onClick={() => { setPerson(p); setChoosing(false); }}
        className={cn("rounded-2xl p-3 text-left ring-1 transition active:scale-[0.98]", sel ? "bg-primary text-primary-foreground ring-primary" : "bg-card ring-black/10 dark:ring-white/15")}
        data-testid={`ml-person-${p.name}`}
      >
        <div className="font-semibold">{p.name}</div>
        {sub && <div className={cn("text-[11px]", sel ? "text-primary-foreground/80" : "text-muted-foreground")}>{sub}</div>}
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-background text-foreground flex flex-col" role="dialog" aria-modal="true" aria-label="登記請假／出差／上課" data-testid="ml-wizard">
      {/* 頂部：左邊「取消」文字按鈕（不用小叉叉），中間標題與步驟 */}
      <header className="shrink-0 border-b border-border/60" style={{ paddingTop: "env(safe-area-inset-top)" }}>
        <div className="h-14 px-2 flex items-center">
          {/* 完成畫面只留下方「完成」，不再出現「取消」 */}
          {done ? <div className="w-[68px]" /> : <button type="button" onClick={onClose} className="w-[68px] h-10 rounded-full text-base text-red-600 dark:text-red-400 font-medium active:bg-muted" data-testid="ml-cancel">取消</button>}
          <div className="flex-1 text-center font-bold">{done ? "登記完成" : "請假／出差／上課"}</div>
          <div className="w-[68px] text-right pr-3 text-xs text-muted-foreground tabular-nums">{done || conflicts ? "" : `${step + 1} / 4`}</div>
        </div>
        {!done && (
          <div className="px-4 pb-2.5 flex gap-1.5">
            {STEPS.map((s, i) => <div key={s} className={cn("h-1.5 flex-1 rounded-full", i <= step ? "bg-red-500" : "bg-muted")} />)}
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto px-4 py-5">
        {done ? (
          <div className="pt-10 text-center" data-testid="ml-done">
            <div className="mx-auto h-16 w-16 rounded-full bg-emerald-100 dark:bg-emerald-950 grid place-items-center"><Check className="h-9 w-9 text-emerald-600" /></div>
            <h2 className="mt-4 text-xl font-bold">已登記</h2>
            <p className="mt-2 text-muted-foreground">{done}</p>
            <p className="mt-1 text-xs text-muted-foreground">連續的日子會自動合成一段。</p>
          </div>
        ) : conflicts ? (
          <div className="space-y-4" data-testid="ml-conflicts">
            <div className="flex items-start gap-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-200 dark:ring-amber-900 p-4">
              <AlertTriangle className="h-6 w-6 text-amber-600 shrink-0" />
              <div>
                <div className="font-semibold text-amber-900 dark:text-amber-200">{person?.name} 這段期間已經有排定的案件</div>
                <div className="text-sm text-amber-900/80 dark:text-amber-200/80 mt-0.5">仍要登記的話，這些案件需要請排件人員改期。</div>
              </div>
            </div>
            <ul className="space-y-2">
              {conflicts.map((c) => (
                <li key={c.id} className="rounded-2xl bg-card ring-1 ring-black/5 dark:ring-white/10 p-3 text-sm">
                  <div className="font-medium">{md(c.surveyDate)} {c.scheduledTime}・{c.caseNumber}</div>
                  <div className="text-muted-foreground truncate">{c.landParcel}</div>
                </li>
              ))}
            </ul>
          </div>
        ) : step === 0 ? (
          <div className="space-y-5">
            <h2 className="text-2xl font-bold">誰要登記？</h2>
            {person && !choosing ? (
              <div className="rounded-3xl bg-card ring-1 ring-black/10 dark:ring-white/15 p-4 flex items-center gap-3" data-testid="ml-who">
                <div className="h-12 w-12 rounded-full bg-primary/10 grid place-items-center"><UserRound className="h-6 w-6 text-primary" /></div>
                <div className="flex-1 min-w-0">
                  <div className="text-lg font-semibold">{person.name}</div>
                  <div className="text-xs text-muted-foreground">{person.kind === "assistant" ? "助理" : "測量員"}{me && person.id === me.id && person.kind === me.kind ? "・你自己" : ""}</div>
                </div>
                <button type="button" onClick={() => setChoosing(true)} className="h-10 px-4 rounded-full bg-muted text-sm font-medium active:scale-95" data-testid="ml-change-who">換人</button>
              </div>
            ) : (
              <>
                <section className="space-y-2">
                  <div className="text-sm text-muted-foreground">測量員</div>
                  <div className="grid grid-cols-3 gap-2">
                    {surveyors.map((s) => <PersonBtn key={s.id} p={{ kind: "surveyor", id: s.id, name: s.name }} />)}
                  </div>
                </section>
                {assistants.length > 0 && (
                  <section className="space-y-2">
                    <div className="text-sm text-muted-foreground">助理</div>
                    <div className="grid grid-cols-3 gap-2">
                      {assistants.map((a) => (
                        <PersonBtn key={a.id} p={{ kind: "assistant", id: a.id, name: a.name }} sub={surveyors.find((s) => s.id === a.surveyorId)?.name ?? "非固定"} />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        ) : step === 1 ? (
          <div className="space-y-5">
            <h2 className="text-2xl font-bold">{person?.name} 要登記什麼？</h2>
            <div className="grid gap-3">
              {LEAVE_TYPES.map((t) => {
                const sel = type === t, Icon = t === "休假" ? CalendarOff : Plane;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => { setType(t); setStep(2); }}
                    className={cn("rounded-3xl p-5 flex items-center gap-4 text-left ring-2 transition active:scale-[0.98]", sel ? LEAVE_STYLES[t].active : cn("bg-card ring-transparent shadow-sm", LEAVE_STYLES[t].text))}
                    data-testid={`ml-type-${t}`}
                  >
                    <Icon className="h-8 w-8 shrink-0" />
                    <div>
                      <div className="text-xl font-bold">{t}</div>
                      <div className={cn("text-sm", sel ? "text-white/85" : "text-muted-foreground")}>{t === "休假" ? "特休、事假、病假、補休" : "公務出差、開會、上課、講習"}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : step === 2 ? (
          <div className="space-y-4">
            <h2 className="text-2xl font-bold">要說明一下嗎？</h2>
            <p className="text-sm text-muted-foreground -mt-2">選填，可以直接按「下一步」略過。</p>
            <div className="flex flex-wrap gap-2">
              {type && REASONS[type].map((r) => (
                <button key={r} type="button" onClick={() => setReason((p) => (p === r ? "" : r))} className={cn("h-10 px-4 rounded-full ring-1 text-sm", reason === r ? "bg-primary text-primary-foreground ring-primary" : "bg-card ring-black/10 dark:ring-white/15")} data-testid={`ml-reason-${r}`}>
                  {r}
                </button>
              ))}
            </div>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={100}
              placeholder={type === "休假" ? "例：特休、家裡有事" : "例：地政局開會、縣府上課"}
              className="w-full rounded-2xl bg-card ring-1 ring-black/10 dark:ring-white/15 p-3 text-base outline-none focus:ring-2 focus:ring-primary"
              data-testid="ml-reason"
            />
          </div>
        ) : (
          <div className="space-y-4">
            <h2 className="text-2xl font-bold">選日期</h2>
            <p className="text-sm text-muted-foreground -mt-2">點一下選、再點一下取消，可以選很多天。</p>
            <div className="rounded-3xl bg-card p-3 shadow-sm ring-1 ring-black/5 dark:ring-white/10">
              <div className="flex items-center justify-between px-1 pb-2">
                <button type="button" onClick={() => setMonth(addMonths(month, -1))} className="h-10 w-10 grid place-items-center rounded-full active:bg-muted" aria-label="上個月"><ChevronLeft className="h-5 w-5" /></button>
                <div className="font-semibold">{format(month, "yyyy")} 年 {format(month, "M")} 月</div>
                <button type="button" onClick={() => setMonth(addMonths(month, 1))} className="h-10 w-10 grid place-items-center rounded-full active:bg-muted" aria-label="下個月"><ChevronRight className="h-5 w-5" /></button>
              </div>
              <div className="grid grid-cols-7 text-center text-xs text-muted-foreground pb-1">{WEEK.map((w) => <div key={w}>{w}</div>)}</div>
              <div className="grid grid-cols-7 gap-1">
                {monthDays.map((d) => {
                  const k = iso(d), sel = dates.includes(k), w = dayInfo(k), taken = takenOn(k), past = k < today;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => toggleDate(k)}
                      className={cn(
                        "h-12 rounded-xl flex flex-col items-center justify-center text-base tabular-nums transition",
                        !isSameMonth(d, month) && "opacity-35",
                        past && !sel && "text-muted-foreground/60",
                        sel ? "bg-red-600 text-white font-bold" : !w.workday ? "text-red-500" : "",
                        k === today && !sel && "ring-2 ring-primary/50",
                      )}
                      aria-pressed={sel}
                      data-testid={`ml-day-${k}`}
                    >
                      {d.getDate()}
                      <span className={cn("text-[9px] leading-3 h-3", sel ? "text-white/85" : "text-muted-foreground")}>{taken ? "已請" : w.label ? w.label.slice(0, 2) : ""}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-2">
              <div className="text-sm text-muted-foreground">時段</div>
              <div className="grid grid-cols-4 gap-2" data-testid="ml-period">
                {(["全天", "上午", "下午", "其他"] as const).map((p) => (
                  <button key={p} type="button" onClick={() => setPeriod(p)} className={cn("h-11 rounded-2xl ring-1 font-medium", period === p ? "bg-primary text-primary-foreground ring-primary" : "bg-card ring-black/10 dark:ring-white/15")} data-testid={`ml-period-${p}`}>
                    {p === "其他" ? "其他時間" : p}<span className="block text-[10px] font-normal opacity-75 -mt-0.5">{p === "其他" ? "自己選" : PERIOD_TIME[p].join("–")}</span>
                  </button>
                ))}
              </div>
              {period === "其他" && (
                <div className="rounded-2xl bg-card ring-1 ring-black/10 dark:ring-white/15 p-3 space-y-2" data-testid="ml-custom">
                  <div className="flex items-center gap-2">
                    <input type="time" step={600} value={custom[0]} onChange={(e) => setCustom([e.target.value, custom[1]])} className="flex-1 h-11 rounded-xl bg-muted px-3 text-base tabular-nums" aria-label="開始時間" data-testid="ml-custom-start" />
                    <span className="text-muted-foreground">到</span>
                    <input type="time" step={600} value={custom[1]} onChange={(e) => setCustom([custom[0], e.target.value])} className="flex-1 h-11 rounded-xl bg-muted px-3 text-base tabular-nums" aria-label="結束時間" data-testid="ml-custom-end" />
                  </div>
                  <div className={cn("text-xs", customBad ? "text-red-600" : "text-muted-foreground")}>
                    {customBad ? "結束時間要晚於開始時間" : "選了多天的話，每天都是這個時段（各登記一筆）。"}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* 底部：大顆的上一步／下一步 */}
      <footer className="shrink-0 border-t border-border/60 bg-background px-4 pt-3" style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}>
        {done ? (
          <button type="button" onClick={onClose} className="w-full h-12 rounded-2xl bg-primary text-primary-foreground text-base font-bold" data-testid="ml-finish">完成</button>
        ) : (
          <>
            {step === 3 && !conflicts && dates.length > 0 && (
              <div className="pb-2 text-sm" data-testid="ml-summary">
                <span className="font-semibold">{person?.name}・{type}</span>
                <span className="text-muted-foreground">・{summary}{periodLabel}・{workdayCount} 個工作天</span>
              </div>
            )}
            <div className="flex gap-2">
              {/* 第一步左上角已有「取消」，下方不再重複；之後才顯示「上一步」 */}
              {(step > 0 || conflicts) && (
                <button type="button" onClick={back} className="h-12 px-5 rounded-2xl bg-muted text-base font-medium" data-testid="ml-back">
                  {conflicts ? "改日期" : "上一步"}
                </button>
              )}
              {conflicts ? (
                <button type="button" disabled={saving} onClick={() => void send(true)} className="flex-1 h-12 rounded-2xl bg-amber-500 text-white text-base font-bold disabled:opacity-50" data-testid="ml-force">
                  {saving ? "登記中…" : "仍要登記"}
                </button>
              ) : (
                <button type="button" disabled={!canNext || saving} onClick={next} className={cn("flex-1 h-12 rounded-2xl text-base font-bold text-white disabled:opacity-40", step === 3 ? "bg-red-600" : "bg-primary")} data-testid="ml-next">
                  {step === 3 ? (saving ? "登記中…" : dates.length ? `確認登記（${dates.length} 天）` : "請點選日期") : step === 2 && !reason.trim() ? "略過，下一步" : "下一步"}
                </button>
              )}
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
