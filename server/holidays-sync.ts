import { pool } from "./db";
import { TW_HOLIDAYS, applyHolidays, holidayYears, parseGovCalendar } from "@shared/holidays";

// v2.42.1 國定假日自動取得：內建只有 2026、2027 年，之後的年度在伺服器啟動時、以及每天檢查一次，
// 向政府行事曆資料（行政院人事行政總處公布，TaiwanCalendar 整理成 JSON）取得今年與明年，存進資料庫。
// 人事總處通常在前一年 6 月左右公布，還沒公布時會取不到，隔天再試。
const SOURCES = (y: number) => [
  `https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/${y}.json`,
  `https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data/${y}.json`,
];

export async function upgradeHolidays(): Promise<void> {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS mapscheduler.holidays (
      date text PRIMARY KEY, label text, kind text NOT NULL DEFAULT 'off', created_at timestamp DEFAULT now())`);
  } catch (error) {
    console.error("國定假日資料表建立失敗：", error);
  }
}

async function loadSaved(): Promise<void> {
  const { rows } = await pool.query("SELECT date, label, kind FROM mapscheduler.holidays");
  applyHolidays(rows);
}

async function fetchYear(y: number): Promise<{ date: string; label: string; kind: "off" | "work" }[] | null> {
  for (const url of SOURCES(y)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const days = await res.json();
      if (!Array.isArray(days) || days.length < 300) continue;   // 整年的資料才用
      return parseGovCalendar(days);
    } catch { /* 換下一個來源 */ }
  }
  return null;
}

export async function syncHolidays(): Promise<void> {
  try {
    await loadSaved();
    const now = new Date().getFullYear();
    const have = new Set(holidayYears());
    for (const y of [now, now + 1]) {
      if (have.has(y)) continue;
      const rows = await fetchYear(y);
      if (!rows || !rows.length) { console.log(`[假日] ${y} 年政府行事曆還取不到，明天再試`); continue; }
      for (const r of rows) {
        if (TW_HOLIDAYS[r.date]) continue;
        await pool.query("INSERT INTO mapscheduler.holidays (date, label, kind) VALUES ($1, $2, $3) ON CONFLICT (date) DO NOTHING", [r.date, r.label, r.kind]);
      }
      applyHolidays(rows);
      console.log(`[假日] 已取得 ${y} 年國定假日 ${rows.filter((r) => r.kind === "off").length} 天、補班 ${rows.filter((r) => r.kind === "work").length} 天`);
    }
  } catch (error) {
    console.error("國定假日自動取得失敗：", error);
  }
}

export function scheduleHolidaySync(): void {
  void syncHolidays();
  setInterval(() => void syncHolidays(), 24 * 60 * 60 * 1000).unref();
}
