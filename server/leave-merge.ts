import { storage } from "./storage";
import { workdayInfo } from "@shared/holidays";
import { planLeaveMerges } from "@shared/leave-merge";

// 把一天一天登記的連續請假併成一筆（測量員與助理都做）。
// 回傳「被刪掉的 id → 保留下來那筆的 id」，讓剛新增的請假被併掉時，API 能回傳合併後的那一筆。
export async function mergeConsecutiveLeaves(): Promise<Map<string, string>> {
  const moved = new Map<string, string>();
  const overrides = new Map((await storage.getWorkdayOverrides()).map((o) => [o.date, o]));
  const isWorkday = (d: string) => workdayInfo(d, overrides).workday;

  const sPlans = planLeaveMerges(await storage.getAllLeaves(true), (l) => l.surveyorName, isWorkday);
  for (const p of sPlans) {
    await storage.updateLeave(p.keep.id, { startDatetime: p.startDatetime, endDatetime: p.endDatetime, reason: p.reason });
    for (const r of p.remove) { await storage.deleteLeave(r.id); moved.set(r.id, p.keep.id); }
  }
  const aPlans = planLeaveMerges(await storage.getAssistantLeaves(true), (l) => l.assistantId, isWorkday);
  for (const p of aPlans) {
    await storage.updateAssistantLeave(p.keep.id, { startDatetime: p.startDatetime, endDatetime: p.endDatetime, reason: p.reason });
    for (const r of p.remove) { await storage.deleteAssistantLeave(r.id); moved.set(r.id, p.keep.id); }
  }
  const n = sPlans.reduce((s, p) => s + p.remove.length, 0) + aPlans.reduce((s, p) => s + p.remove.length, 0);
  if (n) console.log(`[leaves] 連續請假自動合併：併掉 ${n} 筆（測量員 ${sPlans.length} 段、助理 ${aPlans.length} 段）`);
  return moved;
}

// 存檔後跑一次合併；失敗不影響原本的存檔
export async function mergeAfterSave(id: string): Promise<string> {
  try {
    const moved = await mergeConsecutiveLeaves();
    return moved.get(id) ?? id;
  } catch (error) {
    console.error("連續請假合併失敗：", error);
    return id;
  }
}
