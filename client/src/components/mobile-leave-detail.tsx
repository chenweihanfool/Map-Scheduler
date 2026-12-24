import { useEffect, useState } from "react";
import { AlertTriangle, Pencil, Trash2 } from "lucide-react";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerDescription } from "@/components/ui/drawer";
import { invalidateLeaves, type EditableLeave } from "@/components/leave-form";
import { apiRequest } from "@/lib/queryClient";
import { useUndoToast } from "@/lib/undo";
import { useToast } from "@/hooks/use-toast";
import { fmtDate } from "@/lib/date-style";
import { cn } from "@/lib/utils";

// v2.45.0 手機版：點自己的請假／出差可以改時間或刪除（別人的只能看）
type Conflict = { id: string; caseNumber: string; surveyDate: string; scheduledTime: string; landParcel: string };
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const QUICK: [string, string, string][] = [["全天", "08:00", "17:00"], ["上午", "08:00", "12:00"], ["下午", "13:00", "17:00"]];

export function MobileLeaveDetail({ leave, canEdit, onClose }: { leave: EditableLeave | null; canEdit: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [f, setF] = useState({ sd: "", st: "", ed: "", et: "", reason: "" });
  const [saving, setSaving] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);

  useEffect(() => {
    setMode("view"); setConflicts(null); setSaving(false);
    if (leave) {
      const [sd, st] = leave.startDatetime.split(" "), [ed, et] = leave.endDatetime.split(" ");
      setF({ sd, st, ed, et, reason: leave.reason ?? "" });
    }
  }, [leave?.id, leave?.startDatetime, leave?.endDatetime]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!leave) return null;
  const isAsst = leave.kind === "assistant";
  const root = isAsst ? "/api/assistant-leaves" : "/api/leaves";
  const start = `${f.sd} ${f.st}`, end = `${f.ed || f.sd} ${f.et}`;
  const bad = !f.sd || !f.st || !f.et || start >= end;

  const save = async (force: boolean) => {
    if (bad) return;
    setSaving(true);
    try {
      const body = isAsst
        ? { assistantId: leave.surveyorId, assistantName: leave.surveyorName, leaveType: leave.leaveType, startDatetime: start, endDatetime: end, reason: f.reason.trim() || null }
        : { surveyorId: leave.surveyorId, surveyorName: leave.surveyorName, leaveType: leave.leaveType, startDatetime: start, endDatetime: end, reason: f.reason.trim() || null };
      const r = await fetch(`${root}/${leave.id}${force && !isAsst ? "?force=true" : ""}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409 && j.error === "CONFLICT") { setConflicts(j.conflicts as Conflict[]); return; }
      if (!r.ok) throw new Error(j.error || "修改失敗");
      invalidateLeaves();
      toast({ title: `${leave.leaveType || "休假"}已修改`, description: `${leave.surveyorName} ${md(f.sd)} ${f.st} ~ ${md(f.ed || f.sd)} ${f.et}` });
      onClose();
    } catch (e) {
      toast({ title: "修改失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setSaving(false); }
  };

  const remove = async () => {
    setSaving(true);
    try {
      const res = await apiRequest("DELETE", `${root}/${leave.id}`);
      const row = (await res.json()).deleted;
      invalidateLeaves();
      undoToast(`${leave.leaveType || "休假"}已刪除`, `${leave.surveyorName} ${leave.startDatetime} ~ ${leave.endDatetime}`, async () => {
        if (row) await apiRequest("POST", `${root}/restore`, { leave: row });
        invalidateLeaves();
      });
      onClose();
    } catch (e) {
      toast({ title: "刪除失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setSaving(false); }
  };

  const input = "h-11 rounded-xl bg-muted px-3 text-base tabular-nums min-w-0";
  return (
    <Drawer open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DrawerContent data-testid="m-leave-detail">
        <div className="px-5 pb-8 max-h-[80dvh] overflow-y-auto">
          <DrawerHeader className="px-0 text-left">
            <DrawerTitle className="text-red-600 dark:text-red-400">{isAsst ? "助理 " : ""}{leave.surveyorName}・{leave.leaveType || "休假"}</DrawerTitle>
            <DrawerDescription>{fmtDate(leave.startDatetime)} {leave.startDatetime.slice(11)} ~ {fmtDate(leave.endDatetime)} {leave.endDatetime.slice(11)}</DrawerDescription>
          </DrawerHeader>

          {mode === "view" && (
            <div className="space-y-4">
              {leave.reason && <p className="text-sm">{leave.reason}</p>}
              {canEdit ? (
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setMode("edit")} className="h-12 rounded-2xl bg-primary text-primary-foreground font-bold flex items-center justify-center gap-1.5" data-testid="m-leave-edit"><Pencil className="h-4 w-4" />改時間</button>
                  <button type="button" onClick={() => setMode("delete")} className="h-12 rounded-2xl bg-red-50 text-red-600 ring-1 ring-red-200 dark:bg-red-950/40 dark:ring-red-900 font-bold flex items-center justify-center gap-1.5" data-testid="m-leave-delete"><Trash2 className="h-4 w-4" />刪除</button>
                </div>
              ) : <p className="text-xs text-muted-foreground">只有本人可以在手機上修改或刪除；要改別人的請到電腦版「請假管理」。</p>}
            </div>
          )}

          {mode === "delete" && (
            <div className="space-y-3" data-testid="m-leave-confirm-delete">
              <p className="font-medium">確定要刪除這筆{leave.leaveType || "休假"}嗎？</p>
              <p className="text-sm text-muted-foreground">刪除後幾秒內可以按「復原」。</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setMode("view")} className="h-12 px-5 rounded-2xl bg-muted font-medium">返回</button>
                <button type="button" disabled={saving} onClick={() => void remove()} className="flex-1 h-12 rounded-2xl bg-red-600 text-white font-bold disabled:opacity-50" data-testid="m-leave-delete-yes">{saving ? "刪除中…" : "確定刪除"}</button>
              </div>
            </div>
          )}

          {mode === "edit" && (conflicts ? (
            <div className="space-y-3" data-testid="m-leave-conflicts">
              <div className="flex items-start gap-2.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-200 dark:ring-amber-900 p-3 text-sm text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-5 w-5 shrink-0" />新的時間已經有排定的案件，仍要修改的話，這些案件需要請排件人員改期。
              </div>
              <ul className="space-y-1.5 text-sm">
                {conflicts.map((c) => <li key={c.id} className="rounded-xl bg-card ring-1 ring-black/5 dark:ring-white/10 px-3 py-2">{md(c.surveyDate)} {c.scheduledTime}・{c.caseNumber}<div className="text-muted-foreground truncate">{c.landParcel}</div></li>)}
              </ul>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConflicts(null)} className="h-12 px-5 rounded-2xl bg-muted font-medium">改時間</button>
                <button type="button" disabled={saving} onClick={() => void save(true)} className="flex-1 h-12 rounded-2xl bg-amber-500 text-white font-bold disabled:opacity-50" data-testid="m-leave-force">{saving ? "儲存中…" : "仍要修改"}</button>
              </div>
            </div>
          ) : (
            <div className="space-y-3" data-testid="m-leave-form">
              <div className="grid grid-cols-3 gap-2">
                {QUICK.map(([label, s, e]) => (
                  <button key={label} type="button" onClick={() => setF({ ...f, st: s, et: e })} className={cn("h-10 rounded-xl ring-1 text-sm font-medium", f.st === s && f.et === e ? "bg-primary text-primary-foreground ring-primary" : "bg-card ring-black/10 dark:ring-white/15")} data-testid={`m-leave-quick-${label}`}>{label}</button>
                ))}
              </div>
              <label className="block text-sm text-muted-foreground">開始
                <div className="mt-1 grid grid-cols-[1.4fr_1fr] gap-2">
                  <input type="date" value={f.sd} onChange={(e) => setF({ ...f, sd: e.target.value, ed: f.ed < e.target.value ? e.target.value : f.ed })} className={input} data-testid="m-leave-sd" />
                  <input type="time" step={600} value={f.st} onChange={(e) => setF({ ...f, st: e.target.value })} className={input} data-testid="m-leave-st" />
                </div>
              </label>
              <label className="block text-sm text-muted-foreground">結束
                <div className="mt-1 grid grid-cols-[1.4fr_1fr] gap-2">
                  <input type="date" value={f.ed} min={f.sd} onChange={(e) => setF({ ...f, ed: e.target.value })} className={input} data-testid="m-leave-ed" />
                  <input type="time" step={600} value={f.et} onChange={(e) => setF({ ...f, et: e.target.value })} className={input} data-testid="m-leave-et" />
                </div>
              </label>
              <input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={100} placeholder="說明（選填）" className={cn(input, "w-full")} data-testid="m-leave-reason" />
              {bad && <p className="text-xs text-red-600">結束時間要晚於開始時間</p>}
              <div className="flex gap-2">
                <button type="button" onClick={() => setMode("view")} className="h-12 px-5 rounded-2xl bg-muted font-medium">返回</button>
                <button type="button" disabled={bad || saving} onClick={() => void save(false)} className="flex-1 h-12 rounded-2xl bg-primary text-primary-foreground font-bold disabled:opacity-40" data-testid="m-leave-save">{saving ? "儲存中…" : "儲存"}</button>
              </div>
            </div>
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
