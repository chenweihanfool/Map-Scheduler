import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { ArrowLeft, MapPinned, Pencil, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { useLandSections } from "@/lib/use-land-sections";
import { cn } from "@/lib/utils";
import { TOWNSHIPS, type LandSection } from "@shared/land-sections";

// v2.41.0 段資料管理：內建地段（國土測繪中心段代碼表）＋手動新增／修改。
// 地政事務所新設地段或改名時，在這裡補上段代碼與段名，新增案件的地段選單、座標查詢、報表地區都會用到。
type Row = LandSection & { source: "builtin" | "custom" | "override" };
type Draft = { code: string; name: string; township: string; retired: boolean; editing: boolean };
const blank = (): Draft => ({ code: "", name: "", township: TOWNSHIPS[0], retired: false, editing: false });

export default function SectionsPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { all, data } = useLandSections();
  const [q, setQ] = useState("");
  const [town, setTown] = useState<string>("all");
  const [showRetired, setShowRetired] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState("");

  const customCodes = new Set((data?.custom ?? []).map((c) => c.code));
  const builtinCodes = new Set((data?.builtIn ?? []).map((c) => c.code));
  const rows: Row[] = useMemo(() => all.map((s) => ({
    ...s,
    source: customCodes.has(s.code) ? (builtinCodes.has(s.code) ? "override" : "custom") : "builtin",
  })), [all, data]);   // eslint-disable-line react-hooks/exhaustive-deps

  const shown = rows.filter((r) => {
    if (!showRetired && r.retired) return false;
    if (town !== "all" && r.township !== town) return false;
    const k = q.trim();
    if (!k) return true;
    return r.code.includes(k) || r.code.replace(/^0+/, "").startsWith(k) || `${r.township}${r.name}`.includes(k);
  });
  const customCount = rows.filter((r) => r.source !== "builtin").length;

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const res = await fetch("/api/land-sections", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: d.code, name: d.name, township: d.township, retired: d.retired }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "儲存失敗");
      return j as LandSection & { relookup?: number };
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/land-sections"] });
      toast({ title: "段資料已儲存", description: `${r.code} ${r.township}${r.name}${r.relookup ? `；${r.relookup} 件案件重新查座標中` : ""}` });
      setDraft(null);
    },
    onError: (e: Error) => setErr(e.message),
  });
  const remove = useMutation({
    mutationFn: async (code: string) => {
      const res = await fetch(`/api/land-sections/${code}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error("刪除失敗");
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/land-sections"] }); toast({ title: "已刪除" }); },
    onError: (e: Error) => toast({ title: "刪除失敗", description: e.message, variant: "destructive" }),
  });

  const openNew = () => { setErr(""); setDraft(blank()); };
  const openEdit = (r: Row) => { setErr(""); setDraft({ code: r.code, name: r.name, township: r.township, retired: !!r.retired, editing: true }); };
  const codeTaken = draft && !draft.editing && /^\d{1,4}$/.test(draft.code) ? rows.find((r) => r.code === draft.code.padStart(4, "0")) : undefined;

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur">
        <div className="container mx-auto px-4 py-3">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-3">
              <Button variant="ghost" size="icon" onClick={() => navigate("/settings")} data-testid="button-back" aria-label="返回設定">
                <ArrowLeft className="h-5 w-5" />
              </Button>
              <div className="flex items-center gap-2">
                <MapPinned className="h-6 w-6 text-primary" />
                <h1 className="text-xl font-bold">段資料管理</h1>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => navigate("/surveyors")}>測量員管理</Button>
              <Button onClick={openNew} data-testid="button-add-section"><Plus className="h-4 w-4 mr-1" />新增段</Button>
              <ThemeToggle />
            </div>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-6">
        <div className="max-w-3xl mx-auto">
          <Card>
            <CardHeader>
              <CardTitle>地段清單</CardTitle>
              <CardDescription>
                內建 {data?.builtIn.length ?? "…"} 個地段（國土測繪中心段代碼表），手動新增或修改 {customCount} 個。
                地政事務所新設地段或改名時在這裡補上，新增案件的地段選單、座標查詢、報表的鄉鎮判斷都會立即使用。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜尋段代碼或段名，例 0306、水柳坡" className="pl-8" data-testid="input-section-search" />
                </div>
                <div className="flex rounded-md border p-0.5" role="tablist">
                  {["all", ...TOWNSHIPS].map((t) => (
                    <button key={t} type="button" role="tab" aria-selected={town === t} onClick={() => setTown(t)}
                      className={cn("h-8 px-3 rounded text-sm", town === t ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                      {t === "all" ? "全部" : t}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Checkbox checked={showRetired} onCheckedChange={(v) => setShowRetired(!!v)} />顯示已停用
                </label>
              </div>

              <div className="rounded-md border divide-y max-h-[65vh] overflow-y-auto" data-testid="section-list">
                {shown.length === 0 && <div className="p-6 text-center text-sm text-muted-foreground">沒有符合的地段{q ? `，可按「新增段」補上「${q}」` : ""}</div>}
                {shown.map((r) => (
                  <div key={r.code} className={cn("flex items-center gap-3 px-3 py-2 text-sm", r.retired && "opacity-60")} data-testid={`section-${r.code}`}>
                    <span className="font-mono tabular-nums w-12 shrink-0">{r.code}</span>
                    <span className="flex-1 min-w-0 truncate">
                      <span className="text-muted-foreground">{r.township}</span>{r.name}
                    </span>
                    {r.retired && <Badge variant="outline" className="text-[10px]">已停用</Badge>}
                    {r.source === "custom" && <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600">手動新增</Badge>}
                    {r.source === "override" && <Badge className="text-[10px] bg-amber-500 hover:bg-amber-500">已修改</Badge>}
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(r)} title="修改" aria-label={`修改 ${r.code}`}><Pencil className="h-4 w-4" /></Button>
                    {r.source === "custom" && (
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" title="刪除" aria-label={`刪除 ${r.code}`}
                        onClick={() => { if (confirm(`刪除 ${r.code} ${r.township}${r.name}？已經用這個段的案件不受影響。`)) remove.mutate(r.code); }}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                    {r.source === "override" && (
                      <Button variant="ghost" size="icon" className="h-8 w-8" title="還原成內建資料" aria-label={`還原 ${r.code}`}
                        onClick={() => { if (confirm(`把 ${r.code} 還原成內建的段名？`)) remove.mutate(r.code); }}>
                        <RotateCcw className="h-4 w-4" />
                      </Button>
                    )}
                    {r.source === "builtin" && <span className="w-8" />}
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">共 {shown.length} 個。內建地段不能刪除，但可以修改段名或標示停用（停用的段不會出現在新增案件的選單）。</p>
            </CardContent>
          </Card>
        </div>
      </main>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.editing ? `修改段 ${draft.code}` : "新增段"}</DialogTitle>
            <DialogDescription>段代碼 4 碼（可省略開頭的 0）；段名含小段，例「苑裡坑段水柳坡小段」。</DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="space-y-4"
              onSubmit={(e) => { e.preventDefault(); setErr(""); save.mutate(draft); }}
            >
              <div className="grid grid-cols-[6rem_1fr] gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="sec-code">段代碼</Label>
                  <Input id="sec-code" inputMode="numeric" maxLength={4} value={draft.code} disabled={draft.editing}
                    onChange={(e) => setDraft({ ...draft, code: e.target.value.replace(/\D/g, "") })} autoFocus={!draft.editing} data-testid="input-section-code" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sec-name">段名</Label>
                  <Input id="sec-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus={draft.editing} placeholder="例 新興段" data-testid="input-section-name" />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>鄉鎮</Label>
                <div className="flex gap-2">
                  {TOWNSHIPS.map((t) => (
                    <Button key={t} type="button" variant={draft.township === t ? "default" : "outline"} size="sm" onClick={() => setDraft({ ...draft, township: t })}>{t}</Button>
                  ))}
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.retired} onCheckedChange={(v) => setDraft({ ...draft, retired: !!v })} />已停用（重測後併入新段等，只留給舊案件判斷鄉鎮）
              </label>
              {codeTaken && <p className="text-sm text-amber-700 dark:text-amber-400">段代碼 {codeTaken.code} 已經是「{codeTaken.township}{codeTaken.name}」，儲存會改成新的段名。</p>}
              {err && <p className="text-sm text-destructive" role="alert">{err}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)}>取消</Button>
                <Button type="submit" disabled={save.isPending || !draft.code || !draft.name.trim()} data-testid="button-save-section">{save.isPending ? "儲存中…" : "儲存"}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
