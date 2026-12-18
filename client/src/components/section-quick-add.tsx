import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { ALL_LAND_SECTIONS, TOWNSHIPS, applyCustomSections, type LandSection } from "@shared/land-sections";

// v2.42.0 案件表單裡直接新增段：查無段代碼時不用離開表單（填到一半的資料不會不見），
// 存到「段資料管理」後自動選好這個段
export function SectionQuickAdd({ open, initial, onClose, onAdded }: {
  open: boolean;
  initial: string;          // 使用者剛才輸入的文字：數字當段代碼、其他當段名
  onClose: () => void;
  onAdded: (s: LandSection) => void;
}) {
  const { toast } = useToast();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [township, setTownship] = useState<string>(TOWNSHIPS[0]);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) return;
    const t = initial.trim();
    const town = TOWNSHIPS.find((x) => t.startsWith(x));
    const rest = town ? t.slice(town.length) : t;
    setTownship(town ?? TOWNSHIPS[0]);
    setCode(/^\d{1,4}$/.test(rest) ? rest : "");
    setName(/^\d+$/.test(rest) ? "" : rest);
    setErr("");
  }, [open, initial]);

  const codeTaken = /^\d{1,4}$/.test(code) ? ALL_LAND_SECTIONS.find((s) => s.code === code.padStart(4, "0")) : undefined;

  const save = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/land-sections", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, name: name.trim().includes("段") ? name.trim() : `${name.trim()}段`, township, retired: false }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "儲存失敗");
      return j as LandSection & { relookup?: number };
    },
    onSuccess: async (r) => {
      // 先把新段放進本機清單，選單與檢查馬上認得，不用等重新載入
      const res = await fetch("/api/land-sections").then((x) => x.json()).catch(() => null);
      if (res?.custom) { applyCustomSections(res.custom); queryClient.setQueryData(["/api/land-sections"], res); }
      queryClient.invalidateQueries({ queryKey: ["/api/land-sections"] });
      toast({ title: "已新增段", description: `${r.code} ${r.township}${r.name}，段資料管理也看得到` });
      onAdded({ code: r.code, name: r.name, township: r.township });
    },
    onError: (e: Error) => setErr(e.message),
  });

  const ok = /^\d{1,4}$/.test(code) && name.trim() && !codeTaken;
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-[420px]" data-testid="section-quick-add">
        <DialogHeader>
          <DialogTitle>新增段</DialogTitle>
          <DialogDescription>清單裡還沒有這個段。填好段代碼與段名就能繼續排件，案件表單裡填好的資料不會不見。</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (ok) save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="qa-code">段代碼</Label>
            <Input id="qa-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" placeholder="例 1119" autoFocus={!code} data-testid="qa-code" />
            {codeTaken
              ? <p className="text-xs text-destructive">段代碼 {codeTaken.code} 已經是「{codeTaken.township}{codeTaken.name}」{codeTaken.retired ? "（已停用）" : ""}，請確認代碼，或到段資料管理修改</p>
              : <p className="text-xs text-muted-foreground">可在國土測繪中心或地政系統查到，開頭的 0 可省略</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="qa-name">段名</Label>
            <Input id="qa-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="例 大南窩段" autoFocus={!!code} data-testid="qa-name" />
          </div>
          <div className="space-y-1.5">
            <Label>鄉鎮</Label>
            <div className="grid grid-cols-2 gap-2">
              {TOWNSHIPS.map((t) => (
                <button key={t} type="button" onClick={() => setTownship(t)}
                  className={cn("h-9 rounded-md border text-sm", township === t ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")}>{t}</button>
              ))}
            </div>
          </div>
          {err && <p className="text-sm text-destructive">{err}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>取消</Button>
            <Button type="submit" disabled={!ok || save.isPending} data-testid="qa-save">{save.isPending ? "儲存中…" : "新增並選用"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
