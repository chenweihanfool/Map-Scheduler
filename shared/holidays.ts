// 台灣國定假日（行政院人事行政總處行事曆，含補假）。內建 2026、2027 年；
// v2.42.1 之後的年度由伺服器自動向政府行事曆資料（TaiwanCalendar）取得並存進資料庫（見 server/holidays-sync.ts），
// 前端載入 /api/holidays 後用 applyHolidays 併進來，所以新年度不用再改程式。
// 個別日期也可以在月曆的「調整工作日」改成休假或補班（存在 workday_overrides）
export const TW_HOLIDAYS: Record<string, string> = {
  "2026-01-01": "元旦",
  "2026-02-14": "春節", "2026-02-15": "春節", "2026-02-16": "春節", "2026-02-17": "春節", "2026-02-18": "春節",
  "2026-02-19": "春節", "2026-02-20": "春節", "2026-02-21": "春節", "2026-02-22": "春節",
  "2026-02-27": "和平紀念日（補假）", "2026-02-28": "和平紀念日",
  "2026-04-03": "兒童節（補假）", "2026-04-04": "兒童節", "2026-04-05": "清明節", "2026-04-06": "清明節（補假）",
  "2026-05-01": "勞動節",
  "2026-06-19": "端午節",
  "2026-09-25": "中秋節",
  "2026-09-28": "教師節",
  "2026-10-09": "國慶日（補假）", "2026-10-10": "國慶日",
  "2026-10-25": "光復節", "2026-10-26": "光復節（補假）",
  "2026-12-25": "行憲紀念日",
  // 2027（民國 116 年）
  "2027-01-01": "元旦",
  "2027-02-04": "小年夜", "2027-02-05": "除夕", "2027-02-06": "春節", "2027-02-07": "春節", "2027-02-08": "春節",
  "2027-02-09": "春節（補假）", "2027-02-10": "春節（補假）",
  "2027-02-28": "和平紀念日", "2027-03-01": "和平紀念日（補假）",
  "2027-04-04": "兒童節", "2027-04-05": "清明節", "2027-04-06": "兒童節（補假）",
  "2027-04-30": "勞動節（補假）", "2027-05-01": "勞動節",
  "2027-06-09": "端午節",
  "2027-09-15": "中秋節",
  "2027-09-28": "教師節",
  "2027-10-10": "國慶日", "2027-10-11": "國慶日（補假）",
  "2027-10-25": "光復節",
  "2027-12-24": "行憲紀念日（補假）", "2027-12-25": "行憲紀念日",
  "2027-12-31": "元旦（補假）",
};

// 週末補班日（政府行事曆的調整上班日）；內建年度沒有，之後年度由自動取得的資料補上
export const TW_MAKEUP: Record<string, string> = {};

const BUILTIN = new Set(Object.keys(TW_HOLIDAYS));
// 自動取得的假日併進來（內建的優先，不覆蓋）
export function applyHolidays(rows: { date: string; label: string | null; kind: string }[]): void {
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || BUILTIN.has(r.date)) continue;
    if (r.kind === "work") TW_MAKEUP[r.date] = r.label || "補班";
    else TW_HOLIDAYS[r.date] = r.label || "國定假日";
  }
}
// 有國定假日資料的年份（判斷明年的行事曆是否已取得）
export function holidayYears(): number[] {
  return Array.from(new Set([...Object.keys(TW_HOLIDAYS), ...Object.keys(TW_MAKEUP)].map((d) => Number(d.slice(0, 4))))).sort();
}
// 政府行事曆資料（TaiwanCalendar 格式：[{date:"20270101", week:"五", isHoliday:true, description:"開國紀念日"}]）轉成假日／補班日
const NAME_FIX: Record<string, string> = { "開國紀念日": "元旦", "農曆除夕": "除夕", "孔子誕辰紀念日/教師節": "教師節", "臺灣光復暨金門古寧頭大捷紀念日": "光復節" };
export function parseGovCalendar(days: { date: string; week?: string; isHoliday: boolean; description?: string }[]): { date: string; label: string; kind: "off" | "work" }[] {
  const out: { date: string; label: string; kind: "off" | "work" }[] = [];
  for (const d of days) {
    if (!/^\d{8}$/.test(d.date)) continue;
    const date = `${d.date.slice(0, 4)}-${d.date.slice(4, 6)}-${d.date.slice(6, 8)}`;
    const dow = new Date(`${date}T00:00:00`).getDay(), weekend = dow === 0 || dow === 6;
    const desc = (d.description || "").trim();
    if (d.isHoliday && desc) {
      out.push({ date, label: NAME_FIX[desc] ?? desc, kind: "off" });
    } else if (d.isHoliday && !weekend) {
      out.push({ date, label: "放假", kind: "off" });
    } else if (!d.isHoliday && weekend) {
      out.push({ date, label: desc || "補班", kind: "work" });
    }
  }
  return out;
}

export type WorkdayInfo = { workday: boolean; label: string; kind: "holiday" | "off" | "makeup" | "weekend" | "work" };

// 判斷某天是否上班：手動調整 > 國定假日 > 週末
export function workdayInfo(date: string, overrides: { date: string; kind: string; label: string | null }[] | Map<string, { kind: string; label: string | null }>): WorkdayInfo {
  const o = overrides instanceof Map ? overrides.get(date) : overrides.find((x) => x.date === date);
  const dow = new Date(`${date}T00:00:00`).getDay(), weekend = dow === 0 || dow === 6;
  if (o?.kind === "work") return { workday: true, label: o.label || (weekend ? "補班" : "上班"), kind: "makeup" };
  if (o?.kind === "off") return { workday: false, label: o.label || "休假", kind: "off" };
  if (TW_HOLIDAYS[date]) return { workday: false, label: TW_HOLIDAYS[date], kind: "holiday" };
  if (TW_MAKEUP[date]) return { workday: true, label: TW_MAKEUP[date], kind: "makeup" };
  if (weekend) return { workday: false, label: "", kind: "weekend" };
  return { workday: true, label: "", kind: "work" };
}
