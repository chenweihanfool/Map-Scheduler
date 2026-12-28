import { useState } from "react";
import { Pencil, Trash2, UserX } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { LeaveForm, assistantLeaveAsEditable, invalidateLeaves, leaveStyle } from "@/components/leave-form";
import { apiRequest } from "@/lib/queryClient";
import { useUndoToast } from "@/lib/undo";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useAssistants } from "@/lib/assistants";
import { useToday } from "@/lib/use-today";
import type { AssistantLeave, Surveyor } from "@shared/schema";

// v2.45.0 點月曆「助理休 N」：列出今天以後所有助理請假，點到的那天排最上面，可以改時間或刪除
// v2.45.1 其他日子分成「這天之後」與「今天到這天之前」兩區
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const period = (l: AssistantLeave) => {
  const [sd, st] = l.startDatetime.split(" "), [ed, et] = l.endDatetime.split(" ");
  return sd === ed ? `${md(sd)} ${st}–${et}` : `${md(sd)} ${st} – ${md(ed)} ${et}`;
};

export function AssistantLeavesDialog({ date, onClose, surveyors }: { date: string | null; onClose: () => void; surveyors: Surveyor[] }) {
  const { assistants, leaves } = useAssistants();
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const [editing, setEditing] = useState<AssistantLeave | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const today = useToday();

  const covers = (l: AssistantLeave, d: string) => l.startDatetime.slice(0, 10) <= d && l.endDatetime.slice(0, 10) >= d;
  const sorted = leaves.filter((l) => l.endDatetime.slice(0, 10) >= today).sort((a, b) => a.startDatetime.localeCompare(b.startDatetime));
  const onDay = date ? sorted.filter((l) => covers(l, date)) : [];
  const after = date ? sorted.filter((l) => l.startDatetime.slice(0, 10) > date) : sorted;
  const before = date ? sorted.filter((l) => l.endDatetime.slice(0, 10) < date) : [];
  const who = (l: AssistantLeave) => {
    const a = assistants.find((x) => x.id === l.assistantId), p = a?.surveyorId ? surveyors.find((s) => s.id === a.surveyorId)?.name : null;
    return p ? `${p}的助理` : "非固定";
  };

  const remove = async (l: AssistantLeave) => {
    setBusy(l.id);
    try {
      const res = await apiRequest("DELETE", `/api/assistant-leaves/${l.id}`);
      const row = (await res.json()).deleted as AssistantLeave | undefined;
      invalidateLeaves();
      undoToast(`${l.assistantName} 的${l.leaveType || "休假"}已刪除`, period(l), async () => {
        if (row) await apiRequest("POST", "/api/assistant-leaves/restore", { leave: row });
        invalidateLeaves();
      });
    } catch (e) {
      toast({ title: "刪除失敗", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally { setBusy(null); }
  };

  const Row = ({ l }: { l: AssistantLeave }) => (
    <li className="flex items-center gap-2 rounded-lg border px-3 py-2" data-testid={`asst-leave-row-${l.id}`}>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium">
          {l.assistantName}
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">{who(l)}</span>
          <span className={cn("ml-1.5 text-xs", leaveStyle(l.leaveType).text)}>{l.leaveType}</span>
        </div>
        <div className="text-xs text-muted-foreground tabular-nums">{period(l)}{l.reason ? `・${l.reason}` : ""}</div>
      </div>
      <Button size="sm" variant="outline" className="h-8 px-2" onClick={() => setEditing(l)} data-testid={`asst-leave-edit-${l.id}`}><Pencil className="h-3.5 w-3.5 mr-1" />改時間</Button>
      <Button size="sm" variant="outline" className="h-8 px-2 text-red-600 hover:text-red-700" disabled={busy === l.id} onClick={() => void remove(l)} data-testid={`asst-leave-del-${l.id}`}><Trash2 className="h-3.5 w-3.5 mr-1" />刪除</Button>
    </li>
  );

  return (
    <Dialog open={!!date} onOpenChange={(o) => { if (!o) { setEditing(null); onClose(); } }}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto" data-testid="dialog-asst-leaves">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><UserX className="h-5 w-5" />{editing ? `修改 ${editing.assistantName} 的${editing.leaveType || "休假"}` : "助理請假"}</DialogTitle>
        </DialogHeader>
        {editing ? (
          <LeaveForm open={!!editing} editingLeave={assistantLeaveAsEditable(editing)} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} />
        ) : (
          <div className="space-y-4">
            {date && (
              <section className="space-y-2">
                <div className="text-sm font-semibold">{md(date)} 請假（{onDay.length}）</div>
                {onDay.length ? <ul className="space-y-1.5">{onDay.map((l) => <Row key={l.id} l={l} />)}</ul> : <div className="text-sm text-muted-foreground">這天沒有助理請假了。</div>}
              </section>
            )}
            <section className="space-y-2" data-testid="asst-leaves-after">
              <div className="text-sm font-semibold">{date ? `${md(date)} 之後` : "今天以後"}（{after.length}）</div>
              {after.length ? <ul className="space-y-1.5">{after.map((l) => <Row key={l.id} l={l} />)}</ul> : <div className="text-sm text-muted-foreground">沒有助理請假。</div>}
            </section>
            {before.length > 0 && date && (
              <section className="space-y-2" data-testid="asst-leaves-before">
                <div className="text-sm font-semibold text-muted-foreground">今天到 {md(date)} 之前（{before.length}）</div>
                <ul className="space-y-1.5">{before.map((l) => <Row key={l.id} l={l} />)}</ul>
              </section>
            )}
            <p className="text-xs text-muted-foreground">過去的助理請假在「請假管理」頁查看。</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
