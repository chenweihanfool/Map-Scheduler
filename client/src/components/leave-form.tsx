import { useEffect, useState } from "react";
import { DateInput } from "@/components/date-input";
import { fmtDate } from "@/lib/date-style";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertTriangle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { queryClient, apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { caseLabel } from "@/lib/receive";
import { LEAVE_TYPES, normalizeLeaveType, isHelperOf, helpersOf, isMultiDay, lastDateOf, addDaysIso, daysBetween, type LeaveType, type SurveyCase, type Surveyor, type SurveyorLeave, type Assistant, type AssistantLeave } from "@shared/schema";
import { useWorkdays } from "@/hooks/use-workdays";
import { recommendSlot } from "@/lib/recommend-date";
import { useReschedule } from "@/lib/reschedule";

// 兩種類型的顏色比照「測量案件排程」：休假橘、出差／上課紫（v2.40.0 起出差、上課併成一種）
export const LEAVE_STYLES: Record<LeaveType, { text: string; chip: string; active: string }> = {
  "休假": {
    text: "text-orange-600 dark:text-orange-400",
    chip: "border-orange-300 text-orange-700 dark:border-orange-800 dark:text-orange-300",
    active: "bg-orange-500 text-white border-orange-500 hover:bg-orange-500/90",
  },
  "出差／上課": {
    text: "text-purple-600 dark:text-purple-400",
    chip: "border-purple-300 text-purple-700 dark:border-purple-800 dark:text-purple-300",
    active: "bg-purple-500 text-white border-purple-500 hover:bg-purple-500/90",
  },
};

// 舊資料的「出差」「上課」也當成「出差／上課」
export const asLeaveType = (type?: string | null): LeaveType => {
  const t = normalizeLeaveType(type ?? "");
  return (LEAVE_TYPES as readonly unknown[]).includes(t) ? (t as LeaveType) : "休假";
};

// 月曆橫條的材質類別（見 index.css 的 .leave-bar）
export const LEAVE_BAR_CLASS: Record<LeaveType, string> = { "休假": "lv-vacation", "出差／上課": "lv-trip" };
export const leaveBarClass = (type?: string | null) => `leave-bar ${LEAVE_BAR_CLASS[asLeaveType(type)]}`;

export const leaveStyle = (type?: string | null) => LEAVE_STYLES[asLeaveType(type)];

// 時段快選：同一天的上午、下午、全天
const PERIODS = [
  { label: "全天", start: "08:00", end: "17:00" },
  { label: "上午", start: "08:00", end: "12:00" },
  { label: "下午", start: "13:00", end: "17:00" },
];

interface ConflictCase {
  id: string;
  caseNumber: string;
  surveyDate: string;
  scheduledTime: string;
  landParcel: string;
  who?: string;   // 多人登記時：是誰的案件
}

type LeaveSubmitData = {
  surveyorId: string;
  surveyorName: string;
  leaveType: LeaveType;
  startDatetime: string;
  endDatetime: string;
  reason?: string;
};
type Person = { kind: "surveyor" | "assistant"; id: string; name: string };
type PendingLeave = LeaveSubmitData & { kind: "surveyor" | "assistant" };

// 月曆等元件用 /api/leaves、請假管理頁用 /api/leaves?includePast=true，異動後全部更新
export function invalidateLeaves() {
  queryClient.invalidateQueries({
    predicate: (query) => /^\/api\/(leaves|assistant-leaves)/.test(String(query.queryKey[0])),
  });
}

// 助理請假借用同一個表單：kind 為 "assistant" 時 surveyorId／surveyorName 代表助理
export type EditableLeave = SurveyorLeave & { kind?: "surveyor" | "assistant" };
export const assistantLeaveAsEditable = (l: AssistantLeave): EditableLeave => ({
  id: l.id, surveyorId: l.assistantId, surveyorName: l.assistantName, leaveType: l.leaveType,
  startDatetime: l.startDatetime, endDatetime: l.endDatetime, reason: l.reason, externalId: null, createdAt: l.createdAt, kind: "assistant",
});

interface LeaveFormProps {
  open: boolean;
  editingLeave?: EditableLeave | null;
  defaultDate?: string; // YYYY-MM-DD
  onDone: () => void;
  onCancel: () => void;
}

// 登記／編輯請假（休假、出差／上課）：請假管理頁與「新增案件」視窗共用
export function LeaveForm({ open, editingLeave, defaultDate, onDone, onCancel }: LeaveFormProps) {
  const { toast } = useToast();
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictCase[]>([]);
  // 還沒登記成功、等使用者確認的請假（多人出差／上課時可能有好幾位測量員都有排定案件）
  const [pendingList, setPendingList] = useState<PendingLeave[]>([]);
  const pending = pendingList[0] ?? null;
  const [saving, setSaving] = useState(false);
  // 出差／上課可以一次登記多人（測量員、助理都可以選）
  const [people, setPeople] = useState<Person[]>([]);
  const { move, alert: rescheduleAlert } = useReschedule();
  const { info: dayInfo } = useWorkdays();
  const { data: allCases = [] } = useQuery<SurveyCase[]>({ queryKey: ["/api/cases"], enabled: open });
  const { data: allLeaves = [] } = useQuery<SurveyorLeave[]>({ queryKey: ["/api/leaves"], enabled: open });
  const [moving, setMoving] = useState(false);

  // 衝突案件的建議改期時段：把這次要登記的請假也算進去，並依序把已建議的時段當成占用，避免幾件排到同一格
  const suggestions = (() => {
    if (!pending || !conflicts.length) return new Map<string, { date: string; time: string }>();
    const leaves = [...allLeaves.filter((l) => l.id !== editingLeave?.id), ...pendingList.map((p) => ({ surveyorName: p.surveyorName, startDatetime: p.startDatetime, endDatetime: p.endDatetime }) as SurveyorLeave)];
    const booked: SurveyCase[] = [...allCases];
    const out = new Map<string, { date: string; time: string }>();
    conflicts.forEach((cf) => {
      const c = allCases.find((x) => x.id === cf.id);
      if (!c) return;
      if (cf.who && isHelperOf(c, cf.who)) return;   // 只是協辦請假：不改主辦的案件（改用「移出協辦」）
      const rec = recommendSlot({ surveyor: c.surveyor, cases: booked.filter((x) => x.id !== c.id), leaves, isWorkday: (d) => dayInfo(d).workday, after: pending.endDatetime.slice(0, 10) });
      if (!rec) return;
      out.set(c.id, { date: rec.date, time: rec.time });
      booked.push({ ...c, id: `${c.id}-planned`, surveyDate: rec.date, endDate: isMultiDay(c) ? addDaysIso(lastDateOf(c), daysBetween(c.surveyDate, rec.date)) : null, scheduledTime: rec.time });
    });
    return out;
  })();

  const moveOne = (id: string, quiet = false) => new Promise<void>((resolve) => {
    const c = allCases.find((x) => x.id === id), to = suggestions.get(id);
    if (!c || !to) return resolve();
    move(c, to, { quiet, onDone: (u) => { if (u) setConflicts((list) => list.filter((x) => x.id !== id)); resolve(); } });
  });
  // 協辦請假：把這個人從案件的協辦移除，主辦的案件不動
  const dropHelper = async (id: string, who: string) => {
    const c = allCases.find((x) => x.id === id);
    if (!c) return;
    setMoving(true);
    try {
      const rest = helpersOf(c).filter((n) => n !== who);
      await apiRequest("PATCH", `/api/cases/${id}`, { helpers: rest.length ? rest : null });
      await queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      setConflicts((list) => list.filter((x) => !(x.id === id && x.who === who)));
      toast({ title: `已把 ${who} 移出協辦`, description: `${c.surveyor} 的案件時間不變` });
    } catch {
      toast({ title: "移出協辦失敗", variant: "destructive" });
    } finally {
      setMoving(false);
    }
  };
  const moveAll = async () => {
    setMoving(true);
    const ids = conflicts.map((c) => c.id).filter((id) => suggestions.has(id));
    for (const id of ids) await moveOne(id, true);
    setMoving(false);
    toast({ title: `已把 ${ids.length} 件改到建議時段`, description: "改錯了可以打開案件再調整" });
  };

  const blank = () => ({
    kind: "surveyor" as "surveyor" | "assistant",
    surveyorId: "",
    surveyorName: "",
    leaveType: "休假" as LeaveType,
    startDate: defaultDate || "",
    startTime: "08:00",
    endDate: defaultDate || "",
    endTime: "17:00",
    reason: "",
  });
  const [formData, setFormData] = useState(blank);

  useEffect(() => {
    if (!open) return;
    if (editingLeave) {
      const [startDate, startTime] = editingLeave.startDatetime.split(" ");
      const [endDate, endTime] = editingLeave.endDatetime.split(" ");
      setFormData({
        kind: editingLeave.kind ?? "surveyor",
        surveyorId: editingLeave.surveyorId,
        surveyorName: editingLeave.surveyorName,
        leaveType: asLeaveType(editingLeave.leaveType),
        startDate: startDate || "",
        startTime: startTime || "08:00",
        endDate: endDate || "",
        endTime: endTime || "17:00",
        reason: editingLeave.reason || "",
      });
    } else {
      setFormData(blank());
    }
    setPeople([]);
    setPendingList([]);
  }, [open, editingLeave, defaultDate]);

  const { data: surveyorsList = [] } = useQuery<Surveyor[]>({
    queryKey: ["/api/surveyors"],
    enabled: open,
  });
  const { data: assistantsList = [] } = useQuery<Assistant[]>({
    queryKey: ["/api/assistants"],
    enabled: open,
  });

  // 送出一筆：助理請假存到助理請假（不檢查案件衝突）；測量員請假有排定案件時回傳衝突清單
  const send = async (d: PendingLeave, force: boolean): Promise<ConflictCase[] | null> => {
    const isAsst = d.kind === "assistant";
    const root = isAsst ? "/api/assistant-leaves" : "/api/leaves";
    const base = editingLeave ? `${root}/${editingLeave.id}` : root;
    const body = isAsst
      ? { assistantId: d.surveyorId, assistantName: d.surveyorName, leaveType: d.leaveType, startDatetime: d.startDatetime, endDatetime: d.endDatetime, reason: d.reason }
      : { surveyorId: d.surveyorId, surveyorName: d.surveyorName, leaveType: d.leaveType, startDatetime: d.startDatetime, endDatetime: d.endDatetime, reason: d.reason };
    const response = await fetch(force && !isAsst ? `${base}?force=true` : base, {
      method: editingLeave ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) return null;
    const json = await response.json().catch(() => ({}));
    if (response.status === 409 && json.error === "CONFLICT") return (json.conflicts as ConflictCase[]).map((c) => ({ ...c, who: d.surveyorName }));
    throw new Error(json.error || (editingLeave ? "更新失敗" : "登記失敗"));
  };

  // 依序送出；有排定案件的測量員先留著，一起在衝突視窗確認
  const submit = async (list: PendingLeave[], force = false) => {
    setSaving(true);
    const remain: PendingLeave[] = [], found: ConflictCase[] = [];
    let done = 0;
    try {
      for (const d of list) {
        const cf = await send(d, force);
        if (cf?.length) { remain.push(d); found.push(...cf); } else done++;
      }
    } catch (e) {
      toast({ title: editingLeave ? "更新失敗" : "登記失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
      return;
    } finally {
      setSaving(false);
      invalidateLeaves();
    }
    if (remain.length) {
      setPendingList(remain);
      setConflicts(found);
      setConflictOpen(true);
      if (done) toast({ title: `已登記 ${done} 人`, description: `${remain.map((d) => d.surveyorName).join("、")} 有排定案件，請確認` });
      return;
    }
    const type = list[0]?.leaveType ?? "請假";
    toast({ title: editingLeave ? `${type}已更新` : list.length > 1 ? `${type}已登記（${list.length} 人）` : `${type}已登記` });
    setConflictOpen(false);
    setConflicts([]);
    setPendingList([]);
    onDone();
  };
  const saveMutation = { isPending: saving };

  const set = (patch: Partial<ReturnType<typeof blank>>) => setFormData((prev) => ({ ...prev, ...patch }));
  // 出差／上課可多人；休假、編輯既有請假只能一人
  const multi = !editingLeave && formData.leaveType !== "休假";
  const pickType = (t: LeaveType) => {
    if (t === "休假" && multi && people.length) {
      const p = people[0];   // 改回休假：只留第一位
      set({ leaveType: t, kind: p.kind, surveyorId: p.id, surveyorName: p.name });
      setPeople([]);
      return;
    }
    if (t !== "休假" && !multi && !editingLeave && formData.surveyorId) setPeople([{ kind: formData.kind, id: formData.surveyorId, name: formData.surveyorName }]);
    set({ leaveType: t });
  };
  const toggle = (p: Person) => setPeople((list) => (list.some((x) => x.kind === p.kind && x.id === p.id) ? list.filter((x) => !(x.kind === p.kind && x.id === p.id)) : [...list, p]));
  const picked = (kind: Person["kind"], id: string) => people.some((x) => x.kind === kind && x.id === id);

  const handleSubmit = () => {
    const who: Person[] = multi ? people : formData.surveyorId ? [{ kind: formData.kind, id: formData.surveyorId, name: formData.surveyorName }] : [];
    if (!who.length) {
      toast({ title: "請選擇請假的人", variant: "destructive" });
      return;
    }
    if (!formData.startDate || !formData.endDate) {
      toast({ title: "請選擇日期", variant: "destructive" });
      return;
    }
    const startDatetime = `${formData.startDate} ${formData.startTime}`;
    const endDatetime = `${formData.endDate} ${formData.endTime}`;
    if (startDatetime >= endDatetime) {
      toast({ title: "開始時間必須早於結束時間", variant: "destructive" });
      return;
    }
    const list: PendingLeave[] = who.map((p) => ({
      kind: p.kind,
      surveyorId: p.id,
      surveyorName: p.name,
      leaveType: formData.leaveType,
      startDatetime,
      endDatetime,
      // 編輯時要能把原因清空，所以送空字串而不是省略欄位
      reason: editingLeave ? formData.reason : formData.reason || undefined,
    }));
    submit(list);
  };

  const periodActive = (p: (typeof PERIODS)[number]) =>
    formData.startDate && formData.startDate === formData.endDate && formData.startTime === p.start && formData.endTime === p.end;

  return (
    <>
      <div className="space-y-4 py-2">
        <div className="space-y-2">
          <Label>類型</Label>
          <div className="grid grid-cols-2 gap-2" data-testid="seg-leave-type">
            {LEAVE_TYPES.map((t) => (
              <Button
                key={t}
                type="button"
                variant="outline"
                className={cn(formData.leaveType === t && LEAVE_STYLES[t].active)}
                aria-pressed={formData.leaveType === t}
                onClick={() => pickType(t)}
                data-testid={`button-leave-type-${t}`}
              >
                {t}
              </Button>
            ))}
          </div>
        </div>

        {multi ? (
          <div className="space-y-2" data-testid="leave-people">
            <div className="flex items-center justify-between">
              <Label>{formData.leaveType}的人 *（可多選）</Label>
              {people.length > 0 && (
                <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setPeople([])}>清除（已選 {people.length} 人）</button>
              )}
            </div>
            {([["surveyor", "測量員", surveyorsList.map((x) => ({ id: x.id, name: x.name, note: x.businessAttribute }))],
               ["assistant", "助理", assistantsList.map((a) => ({ id: a.id, name: a.name, note: a.surveyorId ? `${surveyorsList.find((x) => x.id === a.surveyorId)?.name ?? ""}的助理` : "非固定" }))]] as const)
              .filter(([, , list]) => list.length)
              .map(([kind, label, list]) => (
                <div key={kind}>
                  <div className="text-xs text-muted-foreground mb-1">{label}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((x) => {
                      const on = picked(kind, x.id);
                      return (
                        <button
                          key={x.id}
                          type="button"
                          onClick={() => toggle({ kind, id: x.id, name: x.name })}
                          className={cn("rounded-full border px-3 py-1 text-sm transition-colors", on ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}
                          title={x.note}
                          aria-pressed={on}
                          data-testid={`leave-person-${x.name}`}
                        >
                          {on && "✓ "}{x.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            <p className="text-xs text-muted-foreground">同一趟出差或上課的人一起勾選，會各自登記一筆，時間與說明相同。</p>
          </div>
        ) : (
        <div className="space-y-2">
          <Label>請假的人 *</Label>
          <Select
            value={formData.surveyorId ? `${formData.kind === "assistant" ? "a" : "s"}:${formData.surveyorId}` : ""}
            onValueChange={(v) => {
              const [k, id] = [v.slice(0, 1), v.slice(2)];
              if (k === "a") set({ kind: "assistant", surveyorId: id, surveyorName: assistantsList.find((a) => a.id === id)?.name || "" });
              else set({ kind: "surveyor", surveyorId: id, surveyorName: surveyorsList.find((s) => s.id === id)?.name || "" });
            }}
            disabled={!!editingLeave}
          >
            <SelectTrigger data-testid="select-leave-surveyor">
              <SelectValue placeholder="選擇測量員或助理" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>測量員</SelectLabel>
                {surveyorsList.map((s) => (
                  <SelectItem key={s.id} value={`s:${s.id}`}>{s.name}（{s.businessAttribute}）</SelectItem>
                ))}
              </SelectGroup>
              {assistantsList.length > 0 && (
                <SelectGroup>
                  <SelectLabel>助理</SelectLabel>
                  {assistantsList.map((a) => (
                    <SelectItem key={a.id} value={`a:${a.id}`}>
                      {a.name}（{a.surveyorId ? `${surveyorsList.find((s) => s.id === a.surveyorId)?.name ?? ""}的助理` : "非固定助理"}）
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
          {formData.kind === "assistant" && <p className="text-xs text-muted-foreground">助理請假不影響排件，只在排件時提醒課長參考。</p>}
        </div>
        )}

        <div className="space-y-2">
          <Label>開始 *</Label>
          <div className="flex gap-2">
            <DateInput
              value={formData.startDate}
              onChange={(v) => {
                // 結束日期還沒填或早於開始日期時，跟著開始日期走
                set({ startDate: v, ...(!formData.endDate || formData.endDate < v ? { endDate: v } : {}) });
              }}
              className="flex-1"
              data-testid="input-leave-start-date"
            />
            <Input
              type="time"
              value={formData.startTime}
              onChange={(e) => set({ startTime: e.target.value })}
              className="w-28"
              data-testid="input-leave-start-time"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label>結束 *</Label>
          <div className="flex gap-2">
            <DateInput
              value={formData.endDate}
              onChange={(v) => set({ endDate: v })}
              className="flex-1"
              data-testid="input-leave-end-date"
            />
            <Input
              type="time"
              value={formData.endTime}
              onChange={(e) => set({ endTime: e.target.value })}
              className="w-28"
              data-testid="input-leave-end-time"
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs text-muted-foreground">當天快選：</span>
            {PERIODS.map((p) => (
              <Button
                key={p.label}
                type="button"
                size="sm"
                variant={periodActive(p) ? "default" : "outline"}
                className="h-7 px-2 text-xs"
                onClick={() => {
                  const d = formData.startDate || defaultDate || "";
                  if (!d) {
                    toast({ title: "請先選擇開始日期", variant: "destructive" });
                    return;
                  }
                  set({ startDate: d, endDate: d, startTime: p.start, endTime: p.end });
                }}
                data-testid={`button-leave-period-${p.label}`}
              >
                {p.label} {p.start}~{p.end}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            跨天請假：例 2026/3/7 08:00 ~ 2026/3/8 17:00 表示兩天
          </p>
        </div>

        <div className="space-y-2">
          <Label>說明（選填）</Label>
          <Input
            value={formData.reason}
            onChange={(e) => set({ reason: e.target.value })}
            placeholder={formData.leaveType === "休假" ? "例：特休、病假" : "例：地政局開會、縣府上課、選舉講習"}
            data-testid="input-leave-reason"
          />
        </div>
      </div>

      <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
        <Button type="button" variant="outline" onClick={onCancel}>取消</Button>
        <Button type="button" onClick={handleSubmit} disabled={saveMutation.isPending} className="bg-red-600 hover:bg-red-700 text-white border-red-700" data-testid="button-submit-leave">
          {saveMutation.isPending ? "處理中..." : editingLeave ? `儲存${formData.leaveType}` : multi && people.length > 1 ? `登記${formData.leaveType}（${people.length} 人）` : `登記${formData.leaveType}`}
        </Button>
      </div>

      {/* 衝突確認 */}
      <AlertDialog open={conflictOpen} onOpenChange={setConflictOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              這段時間已有排定案件
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                {conflicts.length ? (
                  <p>以下 {conflicts.length} 筆案件在{pending?.leaveType ?? "請假"}時段內。可以先把案件改到建議的空檔，或直接{editingLeave ? "儲存修改" : "登記"}。</p>
                ) : (
                  <p className="text-green-700 dark:text-green-400">衝突的案件都改期了，可以{editingLeave ? "儲存修改" : "登記"}了。</p>
                )}
                <div className="max-h-60 overflow-y-auto space-y-1 mt-2">
                  {conflicts.map((c) => {
                    const to = suggestions.get(c.id);
                    const full = allCases.find((x) => x.id === c.id);
                    const asHelper = !!(full && c.who && isHelperOf(full, c.who));
                    return (
                      <div key={c.id} className="text-xs p-2 bg-muted rounded border flex items-center gap-2" data-testid={`conflict-${c.id}`}>
                        <div className="min-w-0 flex-1">
                          {c.who && <span className="font-semibold mr-1">{c.who}：</span>}
                          <span className="font-medium">{caseLabel(c)}</span>
                          {" · "}{fmtDate(c.surveyDate)} {c.scheduledTime}
                          {" · "}{c.landParcel}
                          {asHelper && <span className="ml-1 text-amber-700 dark:text-amber-400">（協辦・主辦 {full!.surveyor}）</span>}
                        </div>
                        {asHelper && (
                          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs shrink-0" disabled={moving} onClick={() => dropHelper(c.id, c.who!)} data-testid={`button-drop-helper-${c.id}`}>
                            移出協辦
                          </Button>
                        )}
                        {to && !asHelper && (
                          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs shrink-0 gap-1" disabled={moving} onClick={() => moveOne(c.id)} data-testid={`button-move-${c.id}`}>
                            <Sparkles className="h-3 w-3 text-primary" />改到 {fmtDate(to.date)} {to.time}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {conflicts.length > 1 && suggestions.size > 1 && (
                  <Button type="button" size="sm" variant="secondary" className="w-full" disabled={moving} onClick={moveAll} data-testid="button-move-all">
                    <Sparkles className="h-3.5 w-3.5 mr-1 text-primary" />{moving ? "改期中…" : `全部改到建議時段（${suggestions.size} 件）`}
                  </Button>
                )}
                <p className="text-[11px] text-muted-foreground">建議時段：{pendingList.map((p) => p.surveyorName).join("、")} 各自在請假結束後最近的空檔（避開其他請假與非工作日，上午優先）。</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>返回修改</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingList.length && submit(pendingList, true)}
              className="bg-amber-600 hover:bg-amber-700 text-white"
              data-testid="button-confirm-force-leave"
            >
              {saveMutation.isPending ? "處理中..." : conflicts.length ? (editingLeave ? "仍要儲存修改" : "仍要登記") : (editingLeave ? "儲存修改" : "登記")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {rescheduleAlert}
    </>
  );
}
