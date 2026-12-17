import { pool } from "./db";
import { AGENT_SEED } from "./agent-seed";
import { CASE_TYPE_ALIASES } from "@shared/schema";

// 啟動時自動補上新增的欄位（v2.9.0 收件日期、收件字；v2.10.0 代理人）與資料表（v2.11.0 代理人資訊；v2.12.0 請假類型；v2.15.0 法院股別、發文字號），並把舊格式案號拆回原位。
//
// 不用 drizzle-kit push：資料表另有刻意不宣告的 geom 欄位（見 shared/schema.ts），
// push 可能會把它刪掉。這裡只做「欄位不存在才新增」與「只改符合舊格式的列」，重複執行不會有影響。
//
// 舊格式案號：1150914-81-2400 → 收件日期 2026-09-14（民國 115 年 9 月 14 日）、
// 收件字 81通圖土、案號 2400。
const RECEIVE_WORD_SQL = `CASE split_part(case_number, '-', 2)
    WHEN '80' THEN '80通數土'
    WHEN '81' THEN '81通圖土'
    WHEN '82' THEN '82通建'
    ELSE split_part(case_number, '-', 2) END`;

export async function upgradeReceiveFields(): Promise<void> {
  try {
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS receive_date text");
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS receive_word text");
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS agent text");
    // SET 內的運算都使用更新前的值，所以 case_number 會在最後才被改成末段號碼
    const result = await pool.query(`
      UPDATE mapscheduler.survey_cases SET
        receive_date = (substring(case_number from 1 for 3)::int + 1911)::text
          || '-' || substring(case_number from 4 for 2)
          || '-' || substring(case_number from 6 for 2),
        receive_word = ${RECEIVE_WORD_SQL},
        case_number = split_part(case_number, '-', 3)
      WHERE receive_date IS NULL
        AND case_number ~ '^[0-9]{3}(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])-[0-9]+-[0-9]+$'
    `);
    console.log(`[schema] 收件欄位檢查完成，拆解舊格式案號 ${result.rowCount ?? 0} 筆`);
  } catch (error) {
    console.error("收件欄位升級失敗，請手動執行 server/schema-upgrade.ts 內的 SQL：", error);
  }
}

// v2.11.0 代理人資訊：資料表不存在才建立；表是空的時候放入「測量案件排程」的代理人通訊錄（只放一次）
export async function upgradeAgents(): Promise<void> {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mapscheduler.agents (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL UNIQUE,
        tel text,
        fax text,
        mobile text,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamp DEFAULT now()
      )`);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM mapscheduler.agents");
    if (rows[0].n > 0) return;
    for (let i = 0; i < AGENT_SEED.length; i++) {
      const a = AGENT_SEED[i];
      await pool.query(
        "INSERT INTO mapscheduler.agents (name, tel, fax, mobile, sort_order) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (name) DO NOTHING",
        [a.name, a.tel || null, a.fax || null, a.mobile || null, i],
      );
    }
    console.log(`[schema] 代理人資訊：放入初始資料 ${AGENT_SEED.length} 筆`);
  } catch (error) {
    console.error("代理人資訊資料表建立失敗：", error);
  }
}

// v2.12.0 請假類型（休假／出差／上課）：欄位不存在才新增，並依原本填的原因推測舊資料的類型（只在新增欄位時做一次）
export async function upgradeLeaveType(): Promise<void> {
  try {
    const { rows } = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'mapscheduler' AND table_name = 'surveyor_leaves' AND column_name = 'leave_type'",
    );
    if (rows.length) return;
    await pool.query("ALTER TABLE mapscheduler.surveyor_leaves ADD COLUMN IF NOT EXISTS leave_type text NOT NULL DEFAULT '休假'");
    const r1 = await pool.query("UPDATE mapscheduler.surveyor_leaves SET leave_type = '上課' WHERE reason ~ '課|講習|訓練|研習'");
    const r2 = await pool.query("UPDATE mapscheduler.surveyor_leaves SET leave_type = '出差' WHERE leave_type = '休假' AND reason ~ '出差|公差'");
    console.log(`[schema] 請假類型欄位已新增，依原因判斷：上課 ${r1.rowCount ?? 0} 筆、出差 ${r2.rowCount ?? 0} 筆`);
  } catch (error) {
    console.error("請假類型欄位升級失敗：", error);
  }
}

// v2.15.0 法院案件：新增股別、發文字號欄位。只在第一次新增欄位時，把舊資料「民信674」這種格式拆開：
// 股別 民信、發文字號 674，申請人（法院名稱）看不出來的一律填苗栗地方法院
export async function upgradeCourtFields(): Promise<void> {
  try {
    const { rows } = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'mapscheduler' AND table_name = 'survey_cases' AND column_name = 'court_division'",
    );
    if (rows.length) return;
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS court_division text");
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS court_doc_no text");
    const split = await pool.query(`
      UPDATE mapscheduler.survey_cases SET
        court_division = substring(trim(owner) from '^([^0-9]+)[0-9]+$'),
        court_doc_no = substring(trim(owner) from '^[^0-9]+([0-9]+)$'),
        owner = '苗栗地方法院'
      WHERE case_type IN ('法院', '法院指界') AND trim(owner) ~ '^[^0-9]+[0-9]+$' AND trim(owner) !~ '法院'
    `);
    const blank = await pool.query(
      "UPDATE mapscheduler.survey_cases SET owner = '苗栗地方法院' WHERE case_type IN ('法院', '法院指界') AND coalesce(trim(owner), '') = ''",
    );
    console.log(`[schema] 法院欄位已新增：拆開股別與發文字號 ${split.rowCount ?? 0} 筆、補上法院名稱 ${blank.rowCount ?? 0} 筆`);
  } catch (error) {
    console.error("法院欄位升級失敗：", error);
  }
}

// v2.15.1 種類名稱統一：建物、新建 → 建物保存。案件、案件類型清單、類型權重都一起改；重複執行沒有影響
export async function upgradeCaseTypeAliases(): Promise<void> {
  try {
    for (const [from, to] of Object.entries(CASE_TYPE_ALIASES)) {
      const moved = await pool.query("UPDATE mapscheduler.survey_cases SET case_type = $2 WHERE case_type = $1", [from, to]);
      const { rows } = await pool.query("SELECT 1 FROM mapscheduler.case_types WHERE name = $1", [to]);
      if (rows.length) await pool.query("DELETE FROM mapscheduler.case_types WHERE name = $1", [from]);
      else await pool.query("UPDATE mapscheduler.case_types SET name = $2 WHERE name = $1", [from, to]);
      await pool.query(
        `UPDATE mapscheduler.system_settings
           SET case_type_weights = (case_type_weights - $1::text) || jsonb_build_object($2::text, coalesce(case_type_weights -> $2::text, case_type_weights -> $1::text))
         WHERE case_type_weights ? $1::text`,
        [from, to],
      );
      if (moved.rowCount) console.log(`[schema] 案件類型「${from}」改為「${to}」：${moved.rowCount} 件`);
    }
  } catch (error) {
    console.error("案件類型名稱統一失敗：", error);
  }
}

// v2.16.0 延期：新增狀態、延期理由與前後案件連結欄位；v2.17.0 連件 subs（欄位不存在才新增）
// v2.31.0：案件最後修改時間（存檔時比對，避免兩人同時編輯互相覆蓋）
export async function upgradeCaseUpdatedAt(): Promise<void> {
  try {
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS updated_at timestamp DEFAULT now()");
  } catch (error) {
    console.error("upgradeCaseUpdatedAt failed:", error);
  }
}

// v2.35.0：排件時間統一成 HH:MM。舊版從月曆格子按「＋」新增會存成「上午 09:00」，
// 造成同日排序錯誤、同步到測量案件排程時認不得時間。可重複執行，沒有這種資料時不做事
export function normalizeTime(t: string | null): string | null {
  if (!t || !/[午]/.test(t)) return t;
  const m = t.match(/(\d{1,2}):(\d{2})/);
  if (!m) return t;
  let h = Number(m[1]);
  if (/下午|晚上/.test(t) && h < 12) h += 12;
  if (/上午|早上/.test(t) && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}
export async function upgradeTimeFormat(): Promise<void> {
  try {
    for (const col of ["scheduled_time", "postponed_to_time", "postponed_from_time"]) {
      const { rows } = await pool.query(`SELECT id, ${col} AS t FROM mapscheduler.survey_cases WHERE ${col} LIKE '%午%'`);
      for (const r of rows) {
        const fixed = normalizeTime(r.t);
        if (fixed && fixed !== r.t) await pool.query(`UPDATE mapscheduler.survey_cases SET ${col} = $1 WHERE id = $2`, [fixed, r.id]);
      }
      if (rows.length) console.log(`upgradeTimeFormat: ${col} 修正 ${rows.length} 筆`);
    }
  } catch (error) {
    console.error("upgradeTimeFormat failed:", error);
  }
}

// v2.36.0：助理與助理請假
export async function upgradeAssistants(): Promise<void> {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS mapscheduler.assistants (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE,
      surveyor_id varchar,
      sort_order integer NOT NULL DEFAULT 0,
      created_at timestamp DEFAULT now())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS mapscheduler.assistant_leaves (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
      assistant_id varchar NOT NULL REFERENCES mapscheduler.assistants(id) ON DELETE CASCADE,
      assistant_name text NOT NULL,
      leave_type text NOT NULL DEFAULT '休假',
      start_datetime text NOT NULL,
      end_datetime text NOT NULL,
      reason text,
      created_at timestamp DEFAULT now())`);
  } catch (error) {
    console.error("upgradeAssistants failed:", error);
  }
}

export async function upgradePostponeFields(): Promise<void> {
  try {
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS subs jsonb");   // v2.17.0 連件
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS end_date text");   // v2.38.0 多日作業的最後一天
    for (const col of ["status", "postpone_reason", "postponed_to_id", "postponed_to_date", "postponed_to_time", "postponed_from_id", "postponed_from_date", "postponed_from_time"]) {
      await pool.query(`ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS ${col} text`);
    }
  } catch (error) {
    console.error("延期欄位升級失敗：", error);
  }
}

// v2.19.0 測量員代表顏色：欄位不存在才新增；新增時把許玉欣改成萊姆綠（原本自動配到的橘色和劉盈村的琥珀色太像），只做一次
export async function upgradeSurveyorColor(): Promise<void> {
  try {
    const { rows } = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'mapscheduler' AND table_name = 'surveyors' AND column_name = 'color'",
    );
    if (rows.length) return;
    await pool.query("ALTER TABLE mapscheduler.surveyors ADD COLUMN IF NOT EXISTS color text");
    await pool.query("UPDATE mapscheduler.surveyors SET color = 'lime' WHERE name = '許玉欣'");
    console.log("[schema] 測量員代表顏色欄位已新增");
  } catch (error) {
    console.error("測量員顏色欄位升級失敗：", error);
  }
}

// v2.20.0 工作日調整：資料表不存在才建立
export async function upgradeWorkdayOverrides(): Promise<void> {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS mapscheduler.workday_overrides (
      date text PRIMARY KEY, kind text NOT NULL, label text, created_at timestamp DEFAULT now())`);
  } catch (error) {
    console.error("工作日調整資料表建立失敗：", error);
  }
}

// v2.24.0 HERMES 請假 API：外部編號欄位與唯一索引（欄位不存在才新增，重複執行沒有影響）
export async function upgradeLeaveExternalId(): Promise<void> {
  try {
    await pool.query("ALTER TABLE mapscheduler.surveyor_leaves ADD COLUMN IF NOT EXISTS external_id text");
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS surveyor_leaves_external_id_key ON mapscheduler.surveyor_leaves (external_id) WHERE external_id IS NOT NULL");
    console.log("[schema] 請假外部編號欄位與唯一索引已檢查");
  } catch (error) {
    console.error("請假外部編號欄位升級失敗：", error);
  }
}

// v2.40.0「出差」與「上課」併成「出差／上課」：把歷史資料一併改寫（只改舊名稱的列，重複執行沒有影響）
export async function upgradeTripClassType(): Promise<void> {
  try {
    const r1 = await pool.query("UPDATE mapscheduler.surveyor_leaves SET leave_type = '出差／上課' WHERE leave_type IN ('出差', '上課', '出差/上課')");
    const r2 = await pool.query("UPDATE mapscheduler.assistant_leaves SET leave_type = '出差／上課' WHERE leave_type IN ('出差', '上課', '出差/上課')");
    const n = (r1.rowCount ?? 0) + (r2.rowCount ?? 0);
    if (n) console.log(`[schema] 出差、上課併成「出差／上課」：測量員 ${r1.rowCount ?? 0} 筆、助理 ${r2.rowCount ?? 0} 筆`);
  } catch (error) {
    console.error("出差／上課類型合併失敗：", error);
  }
}

// v2.41.0 段資料管理：手動地段資料表（不存在才建立）
export async function upgradeLandSections(): Promise<void> {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS mapscheduler.land_sections (
      code text PRIMARY KEY, name text NOT NULL, township text NOT NULL,
      retired boolean NOT NULL DEFAULT false, created_at timestamp DEFAULT now())`);
  } catch (error) {
    console.error("段資料資料表建立失敗：", error);
  }
}

// v2.41.0 協辦：新增 helpers 欄位。第一次新增時，把以前用文字記的協辦轉成協辦欄位（只做一次）：
//   1. 申請人或備註寫「與○○同案／併同／一起／協辦」，而○○當天同一地號另有一筆 → 那筆是重複登記的，刪掉，改成○○那筆的協辦
//   2. 找不到○○那筆 → ○○記為這筆的協辦（文字保留）
//   3. 備註寫「協辦○○」→ ○○記為協辦
export async function upgradeCaseHelpers(): Promise<void> {
  try {
    const { rows: has } = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'mapscheduler' AND table_name = 'survey_cases' AND column_name = 'helpers'",
    );
    if (has.length) return;
    await pool.query("ALTER TABLE mapscheduler.survey_cases ADD COLUMN IF NOT EXISTS helpers jsonb");
    const { rows: people } = await pool.query("SELECT name FROM mapscheduler.surveyors");
    const names: string[] = people.map((p: { name: string }) => p.name);
    if (!names.length) return;
    const alt = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const withRe = new RegExp(`與(${alt})(?:同案|併同|一起|共同|協辦)`), helpRe = new RegExp(`協辦[：:\\s]*(${alt})`);
    const { rows: cases } = await pool.query(
      "SELECT id, surveyor, survey_date, land_parcel, case_number, owner, notes, helpers FROM mapscheduler.survey_cases WHERE status IS DISTINCT FROM '延期' OR status IS NULL",
    );
    const add = new Map<string, Set<string>>(), del = new Set<string>(), log: string[] = [];
    const addHelper = (id: string, name: string) => { if (!add.has(id)) add.set(id, new Set()); add.get(id)!.add(name); };
    for (const c of cases) {
      const text = `${c.owner ?? ""} ${c.notes ?? ""}`;
      const m = text.match(withRe), h = text.match(helpRe);
      const other = m?.[1] ?? h?.[1];
      if (!other || other === c.surveyor || del.has(c.id)) continue;
      const twin = m && cases.find((x: any) => x.id !== c.id && !del.has(x.id) && x.surveyor === other && x.survey_date === c.survey_date && x.land_parcel === c.land_parcel);
      if (twin) {
        del.add(c.id); addHelper(twin.id, c.surveyor);
        log.push(`${c.survey_date} ${c.land_parcel}：刪除 ${c.surveyor} 的重複登記，改為 ${other} 主辦、${c.surveyor} 協辦`);
      } else {
        addHelper(c.id, other);
        log.push(`${c.survey_date} ${c.land_parcel}：${c.surveyor} 主辦、${other} 協辦`);
      }
    }
    for (const [id, set] of Array.from(add)) {
      await pool.query("UPDATE mapscheduler.survey_cases SET helpers = $2::jsonb, updated_at = now() WHERE id = $1", [id, JSON.stringify(Array.from(set))]);
    }
    for (const id of Array.from(del)) await pool.query("DELETE FROM mapscheduler.survey_cases WHERE id = $1", [id]);
    console.log(`[schema] 協辦欄位已新增${log.length ? `，從文字轉換 ${log.length} 筆：\n  ${log.join("\n  ")}` : ""}`);
  } catch (error) {
    console.error("協辦欄位升級失敗：", error);
  }
}
