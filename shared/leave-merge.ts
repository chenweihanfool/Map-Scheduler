// v2.40.0 連續請假自動合併：同一個人、同一種類型的整天請假，一天一天登記時自動併成一筆連續的。
//
// 只合併「前一筆到 17:00 下班、後一筆從 08:00 上班」，而且中間只隔著週末、國定假日或手動調整的休假日；
// 時間重疊的同類型請假也會併在一起。半天假（上午／下午）不會被拉長成整天。
// 有外部編號（HERMES 寫入）的請假不動，否則 HERMES 之後依編號更新或刪除時會改到合併後的那一筆。

export type MergeableLeave = {
  id: string;
  leaveType: string;
  startDatetime: string; // "YYYY-MM-DD HH:MM"
  endDatetime: string;
  reason: string | null;
  externalId?: string | null;
};

export type MergePlan<T extends MergeableLeave> = {
  keep: T;          // 保留這一筆（最早的那筆），改成合併後的時間與原因
  remove: T[];      // 併進去後刪掉的
  startDatetime: string;
  endDatetime: string;
  reason: string | null;
};

const DAY_START = "08:00";
const DAY_END = "17:00";

function nextDay(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

// 前一筆結束到後一筆開始之間是否「連在一起」
export function leavesTouch(prevEnd: string, nextStart: string, isWorkday: (date: string) => boolean): boolean {
  if (nextStart <= prevEnd) return true; // 時間重疊或剛好接上
  const [pd, pt] = prevEnd.split(" ");
  const [nd, nt] = nextStart.split(" ");
  if (pt < DAY_END || nt > DAY_START) return false;
  if (nd <= pd) return false;
  for (let d = nextDay(pd); d < nd; d = nextDay(d)) {
    if (isWorkday(d)) return false;
  }
  return true;
}

export function mergeReasons(list: (string | null | undefined)[]): string | null {
  const seen: string[] = [];
  for (const r of list) {
    for (const part of (r ?? "").split("、")) {
      const s = part.trim();
      if (s && !seen.includes(s)) seen.push(s);
    }
  }
  return seen.length ? seen.join("、") : null;
}

// personKey：同一個人的判斷（測量員用名字、助理用 assistantId）
export function planLeaveMerges<T extends MergeableLeave>(
  leaves: T[],
  personKey: (l: T) => string,
  isWorkday: (date: string) => boolean,
): MergePlan<T>[] {
  const groups = new Map<string, T[]>();
  for (const l of leaves) {
    if (l.externalId) continue;
    const k = `${personKey(l)}|${l.leaveType}`;
    const arr = groups.get(k);
    if (arr) arr.push(l); else groups.set(k, [l]);
  }
  const plans: MergePlan<T>[] = [];
  for (const arr of Array.from(groups.values())) {
    arr.sort((a, b) => a.startDatetime.localeCompare(b.startDatetime) || a.endDatetime.localeCompare(b.endDatetime));
    let run: T[] = [];
    let end = "";
    const flush = () => {
      if (run.length > 1) {
        plans.push({
          keep: run[0],
          remove: run.slice(1),
          startDatetime: run[0].startDatetime,
          endDatetime: end,
          reason: mergeReasons(run.map((r) => r.reason)),
        });
      }
    };
    for (const l of arr) {
      if (run.length && leavesTouch(end, l.startDatetime, isWorkday)) {
        run.push(l);
        if (l.endDatetime > end) end = l.endDatetime;
      } else {
        flush();
        run = [l];
        end = l.endDatetime;
      }
    }
    flush();
  }
  return plans;
}
