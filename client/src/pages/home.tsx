import { useState, useMemo, useEffect, Fragment } from "react";
import { useToday, useOnDayChange } from "@/lib/use-today";
import { addMonths, format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { Plus, Map as MapIcon, Calendar as CalendarIcon, List, Settings, User, CalendarOff, Sparkles, FileBarChart, LayoutGrid, EyeOff, Keyboard } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { CaseFormDialog } from "@/components/case-form-dialog";
import { ScheduleBoard } from "@/components/schedule-board";
import { useSurveyorVisibility } from "@/lib/surveyor-visibility";
import { CasesTable } from "@/components/cases-table";
import { CalendarView } from "@/components/calendar-view";
import { CalendarFilters } from "@/components/calendar-filters";
import { CaseSearch } from "@/components/case-search";
import { CaseDetailDialog } from "@/components/case-detail-dialog";
import { PostponeDialog, ChangePostponeDateDialog, useCancelPostpone } from "@/components/postpone-dialog";
import { CaseMap } from "@/components/case-map";
import { ChangelogTimeline, type ChangelogRelease } from "@/components/changelog-timeline";
import { cn } from "@/lib/utils";
import { isPostponePending, involves, type SurveyCase, type Surveyor, type SystemSettings } from "@shared/schema";
import { useToast } from "@/hooks/use-toast";
import { surveyorColorStyle } from "@/lib/surveyor-colors";

const APP_VERSION = "v2.45.1";
const RELEASE_DATE = "2026-12-28";

const CHANGELOG: ChangelogRelease[] = [
  {
    version: "v2.45.1",
    date: "2026-12-28",
    items: [
      "月曆「助理休 N」視窗：其他日子分成「這天之後」與「今天到這天之前」兩區，不再混在一起",
      "修正台灣早上 8 點前，請假清單會把昨天的請假也列進來（「今天」改用台灣時間判斷）",
    ],
  },
  {
    version: "v2.45.0",
    date: "2026-12-24",
    items: [
      "手機版請假的時段多一個「其他時間」，可以自己選開始、結束時間（選多天時每天都是這個時段）",
      "月曆上的「助理休 N」可以點開：列出今天以後所有助理請假，點到的那天排最上面，可直接改時間或刪除（刪除可復原）",
      "排班表：固定助理請假直接標在搭配的測量員那一格（例「助理 張小明 休」）；最下面「助理請假」列只放非固定助理",
      "手機版點自己的請假／出差，可以直接改時間或刪除（刪除可復原；新時間撞到排定案件會先提醒）",
    ],
  },
  {
    version: "v2.44.1",
    date: "2026-12-21",
    items: [
      "修正測量案件排程讀不到段資料、國定假日與查座標：這三項開放給其他網頁讀取（只能讀，不能改）",
    ],
  },
  {
    version: "v2.44.0",
    date: "2026-12-18",
    items: [
      "新增依「段＋地號」查座標的服務：測量案件排程手動新增的案件（沒有連到 Map-Scheduler）也能在地圖上標出精確位置",
    ],
  },
  {
    version: "v2.43.0",
    date: "2026-12-18",
    items: [
      "已經過的案件改到別天時（編輯日期或在月曆、排班表拖曳），先提醒改用「延期」：原日期留延期紀錄、新日期另建一件，報表與測量案件排程才對得上",
      "按「改用延期」會直接打開延期視窗，延期日期與時間已帶好；確定只是當初日期登記錯，也可以按「仍要更改」直接改",
    ],
  },
  {
    version: "v2.42.1",
    date: "2026-12-18",
    items: [
      "修正 2027 年的國定假日（春節、清明、端午、中秋、國慶等）沒有標示：補上 2027 年行事曆，日曆、工作日計算與跨日請假都會略過假日",
      "往後年度不用再等改版：伺服器每天會自動向公開的政府行事曆資料取得今年與明年的假日與補班日",
      "工作日設定切到還沒公布行事曆的年份時，會提示「行事曆尚未取得，公布後自動補上」",
      "手機版頂部在較窄的手機上不再被擠掉：日期只顯示月日、更新時間改為「10:30 更新」，窄螢幕（約 360px）的紅色按鈕縮成「請假」，標題「某某 的排程」可以完整顯示",
      "手機請假精靈不再重複出現「取消」：第一步只留左上角「取消」，下方「下一步」改成整排；登記完成畫面只留「完成」",
    ],
  },
  {
    version: "v2.42.0",
    date: "2026-12-18",
    items: [
      "地段只能選清單裡的段：輸入清單外的段代碼或段名時，欄位下方顯示「查無段代碼，請先至段資料管理新增」，案件不能儲存（連件也一樣），避免查不到座標、無法導航",
      "不用離開案件表單：按「直接新增這個段」填段代碼、段名、鄉鎮即可新增並自動選好，填到一半的資料不會不見；也可以開新分頁到段資料管理",
      "只打段代碼（開頭的 0 可省略）或段名（例 苑東）離開欄位時，自動換成完整段名",
    ],
  },
  {
    version: "v2.41.2",
    date: "2026-12-17",
    items: [
      "段資料管理新增或修改段之後，地號裡有這個段、之前查不到座標的案件會自動重新查座標（例 大南窩段），查到後就能定位與導航",
    ],
  },
  {
    version: "v2.41.1",
    date: "2026-12-17",
    items: [
      "報表：協辦的人也各算一件（依測量員統計、各月份 × 測量員、測量員交叉表），名字旁標「含協辦 N」；有協辦時合計改為人次",
      "報表：用測量員篩選時，自己協辦的案件也會列出；明細的測量員欄在主辦下方標「協 ○○」",
    ],
  },
  {
    version: "v2.41.0",
    date: "2026-12-17",
    items: [
      "協辦：一件案件可以由多人前往。新增／編輯案件時，在測量員旁按「協辦」選其他測量員；案件只顯示一筆，標「協 ○○」，協辦的人在排班表、手機「我的」也看得到（虛線框、標「協辦・主辦 ○○」）",
      "協辦的人請假、出差時也會檢查衝突；請假衝突是協辦的案件時，可以一鍵「移出協辦」，不會動到主辦的案件",
      "排班表把案件拖到協辦那一列時，兩人對調主辦與協辦，不會有人從案件消失",
      "以前用文字記的協辦（例「與陳啟昌同案」「協辦：○○」）自動轉成協辦；12/24 苑裡坑段水柳坡小段 235-1 等四筆，林威帆那筆重複登記併進陳啟昌的案件、改成協辦",
      "新增「段資料管理」（測量員管理旁）：可以手動新增段代碼與段名，或修改、停用既有的段，地段選單與座標查詢立即更新",
      "搜尋可以用協辦的名字找到案件；報表、地圖、案件明細都會列出協辦",
    ],
  },
  {
    version: "v2.40.1",
    date: "2026-12-12",
    items: [
      "手機版改版後請每個人重新選一次身分（測量員或助理），避免之前有助理選成測量員而看到錯的排程；重選後就不會再問",
    ],
  },
  {
    version: "v2.40.0",
    date: "2026-12-12",
    items: [
      "一天一天登記的連續請假自動合成一筆（同一人、同類型的整天請假，中間只隔週末或假日也算連續；測量員與助理都適用，舊資料啟動時也會整理）；HERMES 寫入、有外部編號的請假不動",
      "「出差」與「上課」合併成一種「出差／上課」（紫色），歷史資料一併改過；外部傳來的舊名稱會自動對應",
      "手機版請假改成整頁一步一步登記：先確認是誰（預設是自己，可換人）→ 選休假或出差／上課 → 選填說明 → 在月曆上點選日期（可多選、選全天／上午／下午），上方「取消」、下方「上一步」，不再用角落的小叉叉",
      "手機版「你是哪一位？」可切換「我是測量員／我是助理」：助理的「我的」「月曆」顯示搭配的測量員那一組的案件和自己的請假，非固定助理顯示大家；電腦版改了助理搭配會自動跟著更新",
    ],
  },
  {
    version: "v2.39.0",
    date: "2026-12-05",
    items: [
      "手機版右上角改成醒目的紅色「請假／出差／上課」按鈕，助理用手機登記請假更好找；手機版不再提供新增案件，避免誤排件（排件請用電腦版）",
      "手機版點開案件預設只看資料、導航、打給代理人；延期、編輯（刪除在編輯畫面裡）收在下方「更多操作」，避免誤改到案件",
    ],
  },
  {
    version: "v2.38.0",
    date: "2026-12-02",
    items: [
      "大案件可以排多日作業：新增或修改案件時，日期旁按「多日」再選最後一天（平常照舊只選一天），會顯示共幾個工作天",
      "月曆、排班表、手機版會在每個工作天顯示這件，標「第 2/3 天」；接續的日子算整天（上午、下午都佔），週末與國定假日跳過",
      "檢查時段衝突、請假衝突、最近空檔推薦都會看整段期間；拖曳改期或延期時整段平移，天數不變",
      "案件清單、詳細資料、搜尋、報表的日期顯示成「115/12/03–12/05」",
    ],
  },
  {
    version: "v2.37.2",
    date: "2026-11-18",
    items: [
      "延期理由多一個選項「當日障礙物未清除（現已清除）」，與測量案件排程一致",
    ],
  },
  {
    version: "v2.37.1",
    date: "2026-11-18",
    items: [
      "右上角紅色按鈕改名為「請假／出差」，手機版「＋」選單同步改名，比較容易找到",
    ],
  },
  {
    version: "v2.37.0",
    date: "2026-11-18",
    items: [
      "出差、上課可以一次登記多人：類型選出差或上課時，人員改成可多選（測量員、助理都可以），各自登記一筆、時間與說明相同；休假維持一次一人",
      "多人登記時，有排定案件的測量員會一起列在衝突視窗，標出是誰的案件，可一鍵改到建議空檔或直接登記",
      "請假管理：一起出差、上課的人顯示「同行：○○」，取消時可勾選一併取消同行的人（可一次復原）",
    ],
  },
  {
    version: "v2.36.0",
    date: "2026-11-16",
    items: [
      "新增助理：在「測量員管理」設定每位助理固定搭配的測量員，或設為非固定助理（支援用）；助理不參與排件",
      "助理請假：紅色「請假」按鈕的人員選單分成測量員、助理，測量員可以代請，助理也能用手機自己登記；請假管理頁一起列出（可篩選只看助理）",
      "排件提醒：只有該測量員的固定助理都請假時，新增案件、延期視窗才會顯示提醒，並列出當天可支援的非固定助理（不擋排件）",
      "排班表：固定助理都請假的時段標「助理休・可找 ○○」，最下方新增「助理請假」列；月曆日期旁顯示「助理休 N」（測量員顯示選單可關閉）",
      "手機版：「我的」在自己的助理都請假、且那半天有案件時提醒；「大家」列出助理請假",
    ],
  },
  {
    version: "v2.35.1",
    date: "2026-11-11",
    items: [
      "修正：頁面開著過夜、或電腦休眠到隔天時「今天」不會換日。現在每 30 秒檢查一次，電腦喚醒、切回頁面時也立刻檢查",
      "換日後月曆、排班表、手機版的「今天」標示一起更新；原本停在本週的排班表會換到新的一週，停在本月的月曆跨月時會換到新月份",
    ],
  },
  {
    version: "v2.35.0",
    date: "2026-11-10",
    items: [
      "畫面會自動更新：切回頁面、網路恢復時，以及開著時每 3 分鐘重新讀取，別人的新增與改期不用重新整理就看得到；手機版可下拉更新並顯示更新時間",
      "修正：在月曆格子按「＋」新增案件時時間欄空白、存成「上午 09:00」；既有這種格式的案件自動改成「09:00」，之後一律存 HH:MM",
      "手機版可以延期：案件詳細資料新增「延期／排定延期日期／更改延期日期」，編輯視窗也有延期、取消延期",
      "手機版「＋」移到右上角，不再擋住清單；提示訊息改在畫面下方，不蓋住標題",
      "修正：案件詳細資料的座標標示（實際為經緯度，顯示到小數 6 位，並可直接在 Google 地圖開啟）",
      "修正：「僅顯示空白時段」不再受「測量員顯示」隱藏的影響；延期、更改延期日期也會檢查是否被其他人改過",
    ],
  },
  {
    version: "v2.34.0",
    date: "2026-11-06",
    items: [
      "全新手機版：第一次打開選「我是誰」，首頁只看自己的排程（今天、本週、30 天件數與下一件），依日期分段的卡片式清單",
      "手機版底部分頁：我的、月曆（小圓點看哪天有案件／請假）、大家（兩週內所有人）、更多（切換我是誰、新增案件、請假、電腦版畫面）",
      "點案件從下方滑出詳細資料，可一鍵導航到案件位置、打電話給代理人或編輯；新增案件與請假收在右下角「＋」",
    ],
  },
  {
    version: "v2.33.1",
    date: "2026-11-06",
    items: [
      "加到手機桌面：新的藍色地圖圖示、桌面名稱「排程」，從桌面打開時全螢幕、不顯示網址列；瀏覽器分頁圖示一併更新",
    ],
  },
  {
    version: "v2.33.0",
    date: "2026-11-06",
    items: [
      "月曆每週依內容自動長高，案件與請假完整顯示、文字換行不截斷，不再被請假橫條擋住",
      "寬螢幕時月曆放不下就在月曆框內捲動，星期列固定在上方；精簡模式同樣依內容長高",
    ],
  },
  {
    version: "v2.32.0",
    date: "2026-11-06",
    items: [
      "首頁「新增案件」（藍）旁新增紅色「請假」按鈕，直接登記休假／出差／上課；快捷鍵 L",
      "新增案件與請假分開：視窗內不再切換，請假視窗的送出按鈕也改成紅色",
      "手機版頁首與月曆工具列不再超出畫面",
    ],
  },
  {
    version: "v2.31.0",
    date: "2026-11-05",
    items: [
      "登記請假遇到已排案件時，每件可一鍵「改到」建議空檔（請假結束後最近的空檔），也可「全部改到建議時段」",
      "刪除案件、取消請假後會跳出「復原」提示，10 秒內按復原即可放回（延期連結一併接回）",
      "兩人同時編輯同一件時，後存的人會看到「這件剛被其他人修改過」，可選放棄自己的修改或仍以自己的內容儲存",
      "月曆、排班表可直接把案件拖到別的日期（排班表也可拖到別的時段或測量員）改期，會檢查非工作日與同時段已有案件，改完可復原",
      "更多快捷鍵：←／→ 換月或換週、T 回今天、1～4 切換分頁、/ 搜尋、? 顯示快捷鍵說明（右上角也有鍵盤圖示）",
      "月曆、排班表點案件改為先看詳細資料，要修改再按「編輯」",
    ],
  },
  {
    version: "v2.30.0",
    date: "2026-11-05",
    items: [
      "延期、更改延期日期時也推薦測量員最近空檔（從原排定日期之後找，避開請假與非工作日，上午優先），按「套用」帶入日期時間",
    ],
  },
  {
    version: "v2.29.1",
    date: "2026-11-05",
    items: [
      "排班表每位測量員的上午、下午各自依內容自動長高，同一排對齊；案件與請假文字換行完整顯示，不再截斷或在格子內捲動；整張表放不下時照常在表格內捲動",
    ],
  },
  {
    version: "v2.29.0",
    date: "2026-11-05",
    items: [
      "月曆、排班表新增「測量員顯示」設定：每位測量員可選顯示、淡化或隱藏，只套用在自己的瀏覽器",
      "點右側測量員卡片篩選時，即使那位設為隱藏也會顯示；隱藏的測量員卡片標上劃線與圖示",
      "右側測量員欄改窄，卡片更精簡",
    ],
  },
  {
    version: "v2.28.0",
    date: "2026-11-05",
    items: [
      "報表改為 A3 橫向，畫面上直接預覽分好的每一頁（含頁碼、製表時間）",
      "新增「年度報表」：選年度即產製全年，另附各月份 × 案件類型、各月份 × 測量員統計，明細依月份分段",
      "案件明細一律附上，欄位為排件日期、案件類型、收件日期、收件字、案號、地段、地號、申請人／法院、測量員；連件列在主件下方",
      "以「下載 PDF」直接存檔為主，「列印」為輔；頁數不限，表頭每頁重複",
    ],
  },
  {
    version: "v2.27.0",
    date: "2026-11-05",
    items: [
      "「列表」分頁收成分頁列最右邊的小圖示，功能不變（全部案件排序、座標狀態）",
      "案件詳細資料在座標沒取得時多一顆「重新查座標」，不用再進列表",
    ],
  },
  {
    version: "v2.26.0",
    date: "2026-11-05",
    items: [
      "月曆新增「精簡模式」切換（會記住）：每位測量員一行，顯示各案件時間，休假／出差／上課以「休」「差」「課」標在名字旁，不再畫橫條",
      "精簡模式點任一行看當天明細，滑鼠移上去可看當天的案件與請假內容",
    ],
  },
  {
    version: "v2.25.0",
    date: "2026-11-05",
    items: [
      "新增「排班表」分頁：每位測量員一列、每個工作日一欄，每格分上午／下午，休假、出差、上課整段畫上斜紋，一眼看出誰哪天哪個時段有空",
      "排班表一次看一週或兩週（會記住），可往前往後翻週；表頭標示國定假日與今天，最下面有每日上午／下午件數",
      "滑到空的時段按「空檔」直接新增案件，自動帶入測量員、日期與上午 09:00／下午 14:00",
      "首頁會記住上次看的分頁（月曆、排班表、列表、地圖）",
    ],
  },
  {
    version: "v2.24.0",
    date: "2026-11-03",
    items: [
      "新增 HERMES 請假 API：個人助理可以直接把請假寫進排程，用外部編號更新或刪除，不會重複",
    ],
  },
  {
    version: "v2.23.2",
    date: "2026-11-01",
    items: [
      "月曆每週改回等高，格子大小一致；案件放不下時在格子內捲動",
    ],
  },
  {
    version: "v2.23.1",
    date: "2026-11-01",
    items: [
      "修正有請假的月份月曆被擠壓：同類型、同時段的請假合成一條橫條（例 三人同一天上課），點一下看當天明細",
      "只有被請假橫條蓋到的日子才預留橫條高度，其他日子的案件直接接在日期下面",
      "每週高度分配更平均，有案件的週至少保留一件案件的高度",
    ],
  },
  {
    version: "v2.23.0",
    date: "2026-11-01",
    items: [
      "寬螢幕（1280px 以上）整頁剛好填滿視窗，不用上下捲動：月曆、列表、地圖自動撐滿，測量員側欄放不下時只捲動側欄",
      "月曆依案件量分配每週高度，案件多的週較高、空的週較矮；單日案件太多時只在該格內捲動",
      "標題列、測量員卡片、頁尾資料來源改得更精簡；手機與較窄螢幕維持原本的上下捲動",
    ],
  },
  {
    version: "v2.22.0",
    date: "2026-11-01",
    items: [
      "日期可選民國或西元（系統設定 → 日期格式，預設民國，只套用在各自的瀏覽器）：全系統日期顯示跟著切換；日期欄位可直接打 1151105、115/11/05 等，也可點小日曆選。資料與同步一律西元",
      "新增案件快捷鍵 N",
      "新增案件選定測量員後，自動推薦該測量員最近的空檔：避開休假、出差、上課與非工作日，以上午 09:00 為主，14 天後才考慮下午 14:00；手動改過日期時間就不覆蓋，可按「套用」",
    ],
  },
  {
    version: "v2.21.0",
    date: "2026-10-30",
    items: [
      "月曆非工作日更醒目：日期改紅色加大粗體，國定假日以紅橘漸層標籤加大字浮水印、調整的休假為琥珀標籤、補班為藍色標籤，週末標「週六／週日」",
      "排到非工作日（週末、國定假日、調整的休假）時跳出警示，確認後才排定；新增、修改日期、延期、更改延期日期都會提醒，補班日不提醒",
    ],
  },
  {
    version: "v2.20.0",
    date: "2026-10-30",
    items: [
      "月曆標示台灣國定假日（含補假），休假日以淡紅斜紋底色區分，補班日標「補班」",
      "新增「調整工作日」：點日期切換上班／休假，可填說明（例 颱風假）；假日改上班即補班，再點一次恢復預設",
      "「僅顯示平日」改名「不顯示六日」；只顯示空檔與新增案件建議日期都會跳過假日、照排補班日",
    ],
  },
  {
    version: "v2.19.0",
    date: "2026-10-31",
    items: [
      "測量員可選代表顏色：測量員管理編輯時點色塊選擇（16 種），月曆案件與首頁測量員卡片跟著變；不選則依排序自動配色",
      "許玉欣改為萊姆綠，與劉盈村（琥珀）區分",
    ],
  },
  {
    version: "v2.18.0",
    date: "2026-10-31",
    items: [
      "修正：按「刪除案件」後確認視窗被蓋住、畫面像當掉；日期選擇器與提示訊息被視窗蓋住的問題一併修正",
      "延期後的新案件：「刪除」改為「取消延期」（刪除新案件、原案件恢復）與「更改延期日期」；原案件也可取消延期",
      "延期前後的案件欄位互相連動：改其中一件的案號、類型、地段地號、申請人、代理人、測量員、備註、連件等，另一件跟著改；日期時間各自獨立",
      "連件可填件數一次產生，類型與地段沿用主件，案號自動遞增（建物／收件字 82 每件 +10，其他每件 +100），產生後仍可修改",
    ],
  },
  {
    version: "v2.17.0",
    date: "2026-10-30",
    items: [
      "新增「連件」（比照測量案件排程）：編輯案件按「＋ 連件」，每件填案號、類型、地段、地號；其餘欄位與主件共用",
      "連件算 1 件排件量與積分，座標只查主件；月曆、列表顯示「＋N」，滑鼠提示與案件詳細列出全部連件",
      "子件可「拆件」變成獨立案件；搜尋也找得到連件的案號、地號",
      "測量案件排程同步時連件會一併帶入、比對",
    ],
  },
  {
    version: "v2.16.0",
    date: "2026-10-30",
    items: [
      "新增「延期」：案件詳細按「延期」，選延期理由（當日下雨、案情複雜需擴大檢測、現場會勘時間過長，或自行輸入）",
      "有選延期日期：原案件標為延期留在原日期作紀錄，並複製一筆到新日期，兩筆互相連結；可先不選日期，畫面上方會提醒尚未排定延期日期",
      "延期的原案件在月曆以刪除線顯示，不佔時段、不算排件量，也不算請假衝突",
      "測量案件排程同步時會一併讀取延期狀態、理由與新案件",
    ],
  },
  {
    version: "v2.15.2",
    date: "2026-10-30",
    items: [
      "修正：系統設定在尚未設定案件類型時，顯示的預設類型清單與實際不符",
    ],
  },
  {
    version: "v2.15.1",
    date: "2026-10-30",
    items: [
      "案件類型「建物」「新建」統一改為「建物保存」（既有案件、類型清單、類型權重一起改）",
    ],
  },
  {
    version: "v2.15.0",
    date: "2026-10-30",
    items: [
      "案件類型為「法院」「法院指界」時，申請人欄位改為「法院」（可選苗栗地方法院、臺灣高等法院臺中分院，也可自行輸入），並多「股別」「發文字號」",
      "舊的法院案件自動拆開，例「民信674」→ 股別 民信、發文字號 674，法院名稱填苗栗地方法院",
      "「所有權人」「地主」統一改稱「申請人」；法院案件在申請人欄位顯示「法院名稱/股別/發文字號」",
      "月曆的案件多顯示代理人（案件標籤、滑鼠提示、當日詳細）",
    ],
  },
  {
    version: "v2.14.0",
    date: "2026-10-30",
    items: [
      "測量員清單可按住左側把手拖動排序（滑鼠、手機觸控都可以），順序模式會依這個順序輪流排件",
      "系統設定的案件類型也可拖動排序；正確標示預設類型",
      "新增業務屬性「課長」：不參與自動排件，也不列入智慧推薦",
      "修正：關閉月曆請假詳細視窗時，標題短暫變空白",
    ],
  },
  {
    version: "v2.13.1",
    date: "2026-10-29",
    items: [
      "開放「測量案件排程」讀取請假資料（只能讀取），案件同步時可一併同步休假、出差、上課",
    ],
  },
  {
    version: "v2.13.0",
    date: "2026-10-29",
    items: [
      "月曆上的休假、出差、上課改成和案件類似的橫條，用斜線底紋顯示，休假橘、出差紫、上課藍",
      "請假超過一天時橫條會橫跨顯示，跨週會接到下一週",
      "點橫條可直接查看詳細內容並編輯；當日詳細視窗的請假也可點開",
      "篩選測量員時，請假也只顯示該測量員的；月曆下方加上請假類型圖例",
    ],
  },
  {
    version: "v2.12.0",
    date: "2026-10-29",
    items: [
      "「新增案件」視窗上方可切換「測量案件」或「休假／出差／上課」，直接登記請假（比照測量案件排程）",
      "請假新增類型：休假、出差、上課，月曆以橘、紫、藍區分，並顯示類型與時段",
      "請假可快選當天的全天、上午、下午；從月曆某天新增時自動帶入該日期",
      "請假管理頁顯示類型，可依類型搜尋；舊資料依原因自動判斷類型",
    ],
  },
  {
    version: "v2.11.0",
    date: "2026-10-28",
    items: [
      "系統設定新增「代理人資訊」：代理人的電話、傳真、手機，可新增、修改、刪除",
      "內建「測量案件排程」的代理人通訊錄 17 筆",
      "新增、編輯案件時，代理人欄位可直接從代理人資訊選（也可自行輸入）",
    ],
  },
  {
    version: "v2.10.0",
    date: "2026-10-28",
    items: [
      "新增、編輯案件時，申請人旁新增「代理人」欄位（選填）",
      "案件詳細資料顯示代理人；搜尋也可找代理人",
    ],
  },
  {
    version: "v2.9.1",
    date: "2026-10-28",
    items: [
      "案號改為選填，還沒收件的案件可以先建立；收件日期、收件字同樣可留空",
      "沒有案號的案件在列表、地圖、搜尋、報表等處顯示「（未收件）」",
    ],
  },
  {
    version: "v2.9.0",
    date: "2026-10-28",
    items: [
      "新增、編輯案件時，案號上方新增「收件日期」與「收件字」",
      "收件字可直接輸入或從清單選擇（80通數土、81通圖土、82通建），輸入 81 會自動帶出 81通圖土",
      "舊格式案號（例 1150914-81-2400）自動拆回原位：收件日期 115 年 9 月 14 日、收件字 81通圖土、案號 2400",
      "案件列表與案件詳細資料顯示收件日期（民國年）與收件字；搜尋也可找收件字",
    ],
  },
  {
    version: "v2.8.2",
    date: "2026-10-28",
    items: [
      "開放其他網頁（例如測量案件排程）讀取案件與測量員清單，只開放讀取，不開放新增、修改、刪除",
    ],
  },
  {
    version: "v2.8.1",
    date: "2026-10-12",
    items: [
      "修正地圖視圖下搜尋結果下拉選單被地圖標記遮住的問題，搜尋選單、篩選選單與對話框現在都會顯示在地圖上方",
      "修正搜尋框清除鈕（×）跑到放大鏡旁邊、把搜尋框往上擠的問題",
    ],
  },
  {
    version: "v2.8.0",
    date: "2026-10-12",
    items: [
      "寬螢幕版面優化：首頁最大寬度由 1280px 放寬到 1920px，排程區可使用更多畫面空間",
      "螢幕寬度 1280px 以上時，測量員卡片改為右側固定側欄，捲動日曆時仍可隨時點選篩選",
      "寬螢幕下日曆每日格子可顯示更多案件（不必展開即可看到 3–4 位測量員的案件），地圖高度改為隨視窗延伸",
    ],
  },
  {
    version: "v2.7.0",
    date: "2026-10-12",
    items: [
      "日曆點選案件開啟的編輯視窗新增「刪除案件」按鈕，刪除前會再次確認",
      "更新日誌改為時間軸顯示：左側為版本號與日期，右側內容可展開／折疊（預設只展開最新版本）",
      "新增 /api/health 端點，可用來確認線上部署的版本",
    ],
  },
  {
    version: "v2.6.1",
    date: "2026-10-09",
    items: [
      "新增案件的地段選單顯示段代碼，依段代碼由小到大排列，可直接輸入段代碼或段名查詢",
      "地段清單依國土測繪中心現行段代碼表更新，補上 14 個新地段（含南勢林坑段、城南溪南段、城北段等），已停用的舊地段不再出現在選單",
    ],
  },
  {
    version: "v2.6.0",
    date: "2026-10-08",
    items: [
      "新增「報表」頁：可選時間區間，依測量員、案件類型、地區（通霄／苑裡）或總計統計，並可列印／另存 PDF",
      "請假紀錄可編輯，並新增測量員、狀態、關鍵字篩選與排序（新到舊／舊到新）",
      "首頁測量員卡片不再顯示案件數，改由報表查看",
      "修正深色模式下日期／時間欄位圖示呈黑色看不清楚的問題",
    ],
  },
  {
    version: "v2.5.0",
    date: "2026-03-24",
    items: [
      "日曆新增「隱藏週末」切換鈕，切換後以五欄顯示平日，每日欄位更寬敞",
      "案件標籤滑鼠懸停即顯示完整地號、時間、類型、地主資訊，浮動於所有元件之上不被遮擋",
    ],
  },
  {
    version: "v2.4.0",
    date: "2026-03-17",
    items: [
      "日曆新增「當日放大視窗」：點擊日期數字即可展開查看當日全部案件（依承辦人分組），並可直接編輯或新增",
      "修正請假衝突訊息框被登記視窗遮擋的問題，偵測到衝突時自動切換至確認視窗",
    ],
  },
  {
    version: "v2.3.0",
    date: "2026-03-17",
    items: [
      "新增「淡化過去案件」切換開關，可在日曆、清單、地圖三種檢視同步淡化過期案件",
      "請假管理改為時段制（起訖日期＋時間），支援跨日請假",
      "新增請假衝突偵測：送出請假前自動比對已排定案件，可選擇取消或強制送出",
      "智慧推薦面板新增計分說明（相同地號 +10 分、鄰近 ±10 筆 +5 分）及每位推薦人的分數顯示",
    ],
  },
  {
    version: "v2.2.0",
    date: "2026-02-23",
    items: [
      "新增地圖檢視，可在 OpenStreetMap 上查看案件座標分佈",
      "案件篩選新增「僅顯示未指派」開關",
      "自動排程支援循序制與積分制兩種模式",
      "案件類型可自訂新增與管理",
    ],
  },
  {
    version: "v2.1.0",
    date: "2026-01-26",
    items: [
      "新增智慧推薦測量員，根據歷史地號自動評分",
      "NLSC 座標自動查詢，支援苗栗縣 GIS 備援",
      "月曆檢視可依測量員或案件類型篩選",
    ],
  },
];


export default function Home() {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editCase, setEditCase] = useState<SurveyCase | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  const [currentMonth, setCurrentMonth] = useState(new Date());
  // 跨月時，原本停在「這個月」的月曆跟著換到新的月份（停在其他月份就不動）
  useOnDayChange((now, prev) => {
    setCurrentMonth((m) => (format(m, "yyyy-MM") === prev.slice(0, 7) ? new Date(`${now}T00:00:00`) : m));
  });
  type View = "calendar" | "board" | "list" | "map";
  // 記住上次看的分頁（月曆、排班表、列表、地圖）
  const [activeView, setActiveViewState] = useState<View>(() => {
    try { const v = localStorage.getItem("ms-home-view"); return v === "board" || v === "list" || v === "map" ? v : "calendar"; } catch { return "calendar"; }
  });
  const setActiveView = (v: View) => { setActiveViewState(v); try { localStorage.setItem("ms-home-view", v); } catch { /* 只影響這次 */ } };
  const { visOf } = useSurveyorVisibility();
  const [formKind, setFormKind] = useState<"case" | "leave">("case");
  const openLeave = () => { setEditCase(null); setSelectedDate(undefined); setFormKind("leave"); setIsFormOpen(true); };
  const [slotDefaults, setSlotDefaults] = useState<{ surveyor: string; time: string } | null>(null);
  
  const [surveyorFilter, setSurveyorFilter] = useState("");
  const [caseTypeFilter, setCaseTypeFilter] = useState("");
  const [showVacantOnly, setShowVacantOnly] = useState(false);
  const [dimPastCases, setDimPastCases] = useState(false);
  
  const [detailCase, setDetailCase] = useState<SurveyCase | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [selectedMapCaseId, setSelectedMapCaseId] = useState<string | null>(null);
  const [isChangelogOpen, setIsChangelogOpen] = useState(false);

  const { data: cases = [], isLoading } = useQuery<SurveyCase[]>({
    queryKey: ["/api/cases"],
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && data.some(c => c.coordinateStatus === "pending" || c.coordinateStatus === "processing")) {
        return 2000;
      }
      return false;
    },
  });

  const { data: surveyorsList = [] } = useQuery<Surveyor[]>({
    queryKey: ["/api/surveyors"],
  });

  const { data: settings } = useQuery<SystemSettings>({
    queryKey: ["/api/settings"],
  });

  // Calculate next assignee based on assignment mode
  const nextAssigneeId = useMemo(() => {
    const eligibleSurveyors = surveyorsList.filter(s => s.businessAttribute === "複丈組");
    if (eligibleSurveyors.length === 0) return null;

    if (settings?.assignmentMode === "points") {
      // Points mode: lowest points is next
      const lowestPointsSurveyor = eligibleSurveyors.reduce((min, s) => 
        s.points < min.points ? s : min, eligibleSurveyors[0]);
      return lowestPointsSurveyor.id;
    } else {
      // Sequential mode: next after lastAssignedSurveyorId
      const lastId = settings?.lastAssignedSurveyorId;
      if (!lastId) {
        return eligibleSurveyors[0].id;
      }
      const lastIndex = eligibleSurveyors.findIndex(s => s.id === lastId);
      const nextIndex = (lastIndex + 1) % eligibleSurveyors.length;
      return eligibleSurveyors[nextIndex].id;
    }
  }, [surveyorsList, settings]);

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      const matchesSurveyor = !surveyorFilter || surveyorFilter === "all" || involves(c, surveyorFilter);   // 協辦的也算
      const matchesCaseType = !caseTypeFilter || caseTypeFilter === "all" || c.caseType === caseTypeFilter;
      return matchesSurveyor && matchesCaseType;
    });
  }, [cases, surveyorFilter, caseTypeFilter]);

  const handleSurveyorCardClick = (surveyorName: string) => {
    if (surveyorFilter === surveyorName) {
      setSurveyorFilter("");
    } else {
      setSurveyorFilter(surveyorName);
    }
  };

  const handleEdit = (surveyCase: SurveyCase) => {
    setEditCase(surveyCase);
    setSelectedDate(undefined);
    setIsFormOpen(true);
  };

  // 快捷鍵（正在打字或已有視窗開著時不作用）：
  // N 新增案件、←／→ 上一個／下一個月（排班表為週）、T 回今天、1～4 切換月曆／排班表／地圖／列表、/ 搜尋、? 快捷鍵說明
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]')) return;
      const k = e.key;
      const nav = (step: number) => {
        if (activeView === "board") window.dispatchEvent(new CustomEvent("ms-board-nav", { detail: step }));
        else setCurrentMonth((m) => (step === 0 ? new Date() : addMonths(m, step)));
      };
      const views: Record<string, View> = { "1": "calendar", "2": "board", "3": "map", "4": "list" };
      if (k === "n" || k === "N") { setEditCase(null); setSelectedDate(undefined); setFormKind("case"); setIsFormOpen(true); }
      else if (k === "l" || k === "L") openLeave();
      else if (k === "ArrowLeft") nav(-1);
      else if (k === "ArrowRight") nav(1);
      else if (k === "t" || k === "T") nav(0);
      else if (views[k]) setActiveView(views[k]);
      else if (k === "/") (document.querySelector('input[placeholder^="搜尋案件"]') as HTMLInputElement | null)?.focus();
      else if (k === "?") setShortcutsOpen(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeView]);

  const handleDateClick = (date: Date) => {
    setEditCase(null);
    setSelectedDate(date);
    setIsFormOpen(true);
  };

  const handleCloseForm = (open: boolean) => {
    setIsFormOpen(open);
    if (!open) {
      setSlotDefaults(null);
      setFormKind("case");
      setEditCase(null);
      setSelectedDate(undefined);
    }
  };

  const clearFilters = () => {
    setSurveyorFilter("");
    setCaseTypeFilter("");
    setShowVacantOnly(false);
    setDimPastCases(false);
  };

  const handleCaseDetail = (surveyCase: SurveyCase) => {
    setDetailCase(surveyCase);
    setIsDetailOpen(true);
    setSelectedMapCaseId(surveyCase.id);
  };

  const { toast } = useToast();
  const [postponeCase, setPostponeCase] = useState<SurveyCase | null>(null);
  const [postponeInit, setPostponeInit] = useState<{ date: string; time: string } | null>(null);
  const [changeDateCase, setChangeDateCase] = useState<SurveyCase | null>(null);
  const cancelPostpone = useCancelPostpone();
  const openCaseById = (id: string) => {
    const c = cases.find((x) => x.id === id);
    if (c) handleCaseDetail(c);
    else toast({ title: "找不到這筆案件，可能已被刪除" });
  };
  const pendingPostpones = cases.filter((c) => isPostponePending(c) && c.surveyDate >= "2026-01-01");

  const handleEditFromDetail = (surveyCase: SurveyCase) => {
    setEditCase(surveyCase);
    setSelectedDate(undefined);
    setIsFormOpen(true);
  };

  return (
    <div className="min-h-screen bg-background xl:h-screen xl:min-h-[720px] xl:flex xl:flex-col">
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="max-w-[1920px] mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between gap-2 sm:gap-4 h-16">
            <div className="flex items-center gap-3 shrink-0">
              <MapIcon className="h-6 w-6 text-primary" />
              <div className="hidden sm:flex items-center gap-2">
                <h1 className="text-xl font-semibold">測量案件排程系統</h1>
                <button
                  onClick={() => setIsChangelogOpen(true)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 hover:bg-primary/20 transition-colors text-primary text-xs font-medium"
                  data-testid="button-changelog"
                >
                  <Sparkles className="h-3 w-3" />
                  {APP_VERSION}
                </button>
              </div>
            </div>
            <div className="flex-1 min-w-0 max-w-md sm:mx-4">
              <CaseSearch onCaseSelect={handleCaseDetail} />
            </div>
            <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
              <Button onClick={() => { setEditCase(null); setSelectedDate(undefined); setIsFormOpen(true); }} data-testid="button-add-case" title="新增案件（快捷鍵 N）" className="px-3 sm:px-4">
                <Plus className="h-4 w-4 sm:mr-2" />
                <span className="hidden sm:inline">新增案件</span>
                <kbd className="hidden lg:inline ml-2 rounded border border-white/40 px-1 text-[10px] font-mono leading-4 opacity-80">N</kbd>
              </Button>
              <Button onClick={openLeave} className="bg-red-600 hover:bg-red-700 text-white border-red-700 px-3 sm:px-4" data-testid="button-add-leave" title="登記休假／出差／上課（快捷鍵 L）">
                <CalendarOff className="h-4 w-4 sm:mr-2" />
                <span className="hidden sm:inline">請假／出差</span>
                <kbd className="hidden lg:inline ml-2 rounded border border-white/40 px-1 text-[10px] font-mono leading-4 opacity-80">L</kbd>
              </Button>
              <Link href="/reports">
                <Button variant="outline" className="px-3 sm:px-4" data-testid="button-reports">
                  <FileBarChart className="h-4 w-4 sm:mr-2" />
                  <span className="hidden sm:inline">報表</span>
                </Button>
              </Link>
              <Link href="/leaves">
                <Button variant="outline" className="px-3 sm:px-4" data-testid="button-leaves">
                  <CalendarOff className="h-4 w-4 sm:mr-2" />
                  <span className="hidden sm:inline">請假管理</span>
                </Button>
              </Link>
              <Button variant="ghost" size="icon" className="hidden md:inline-flex" onClick={() => setShortcutsOpen(true)} title="快捷鍵（?）" aria-label="快捷鍵" data-testid="button-shortcuts">
                <Keyboard className="h-4 w-4" />
              </Button>
              <Link href="/settings">
                <Button variant="ghost" size="icon" data-testid="button-settings">
                  <Settings className="h-5 w-5" />
                </Button>
              </Link>
              <ThemeToggle />
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-[1920px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 xl:py-3 xl:flex-1 xl:min-h-0 xl:flex xl:flex-col">
        {pendingPostpones.length > 0 && (
          <div className="mb-4 xl:mb-2 shrink-0 rounded-lg border border-amber-400 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 px-4 py-2.5 text-sm flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="banner-postpone-pending">
            <span className="font-medium text-amber-800 dark:text-amber-300">⚠ 有 {pendingPostpones.length} 件延期案件尚未排定延期日期：</span>
            {pendingPostpones.map((c) => (
              <button key={c.id} type="button" className="text-amber-700 dark:text-amber-400 underline-offset-2 hover:underline" onClick={() => handleCaseDetail(c)}>
                {c.surveyDate.slice(5).replace("-", "/")} {c.landParcel}（{c.surveyor}）
              </button>
            ))}
          </div>
        )}
        {/* 寬螢幕（xl 以上）：左側排程、右側測量員側欄；較窄時測量員卡片排在下方 */}
        <div className="xl:flex xl:gap-4 xl:flex-1 xl:min-h-0">
        <Card className="mb-6 xl:mb-0 xl:flex-1 xl:min-w-0 xl:flex xl:flex-col xl:min-h-0">
          <CardHeader className="pb-3 xl:px-4 xl:pt-3 xl:pb-2">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="xl:flex xl:items-baseline xl:gap-3">
                <CardTitle className="text-lg">測量排程</CardTitle>
                <CardDescription>
                  共 {filteredCases.length} 筆案件{filteredCases.length !== cases.length && ` (已篩選，總共 ${cases.length} 筆)`}
                </CardDescription>
              </div>
              <Tabs value={activeView} onValueChange={(v) => setActiveView(v as View)}>
                <TabsList>
                  <TabsTrigger value="calendar" data-testid="tab-calendar">
                    <CalendarIcon className="h-4 w-4 mr-2" />
                    月曆
                  </TabsTrigger>
                  <TabsTrigger value="board" data-testid="tab-board">
                    <LayoutGrid className="h-4 w-4 mr-2" />
                    排班表
                  </TabsTrigger>
                  <TabsTrigger value="map" data-testid="tab-map">
                    <MapIcon className="h-4 w-4 mr-2" />
                    地圖
                  </TabsTrigger>
                  {/* 列表較少用，收成最右邊的小圖示：全部案件排序、座標狀態、重新查座標 */}
                  <TabsTrigger value="list" className="px-2" title="列表：全部案件依案號／測量員／日期排序、看座標狀態" aria-label="列表" data-testid="tab-list">
                    <List className="h-4 w-4" />
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          </CardHeader>
          <CardContent className="xl:px-4 xl:pb-3 xl:flex-1 xl:min-h-0 xl:flex xl:flex-col">
            <div className="mb-4 xl:mb-2 shrink-0">
              <CalendarFilters
                surveyorFilter={surveyorFilter}
                onSurveyorFilterChange={setSurveyorFilter}
                caseTypeFilter={caseTypeFilter}
                onCaseTypeFilterChange={setCaseTypeFilter}
                showVacantOnly={showVacantOnly}
                onShowVacantOnlyChange={setShowVacantOnly}
                dimPastCases={dimPastCases}
                onDimPastCasesChange={setDimPastCases}
                onClearFilters={clearFilters}
              />
            </div>
            
            {activeView === "calendar" && (
              <CalendarView
                cases={filteredCases}
                currentMonth={currentMonth}
                onMonthChange={setCurrentMonth}
                onDateClick={handleDateClick}
                onCaseClick={handleCaseDetail}
                surveyorFilter={surveyorFilter}
                caseTypeFilter={caseTypeFilter}
                showVacantOnly={showVacantOnly}
                dimPastCases={dimPastCases}
              />
            )}
            {activeView === "board" && (
              <ScheduleBoard
                cases={filteredCases}
                surveyorFilter={surveyorFilter}
                dimPastCases={dimPastCases}
                onCaseClick={handleCaseDetail}
                onAdd={(date, surveyor, time) => {
                  setEditCase(null);
                  setSelectedDate(date);
                  setSlotDefaults({ surveyor, time });
                  setIsFormOpen(true);
                }}
              />
            )}
            {activeView === "list" && (
              <div className="xl:flex-1 xl:min-h-0 xl:overflow-auto">
                <CasesTable 
                  cases={filteredCases} 
                  isLoading={isLoading} 
                  onEdit={handleEdit}
                  dimPastCases={dimPastCases}
                />
              </div>
            )}
            {activeView === "map" && (
              <CaseMap
                cases={filteredCases}
                onCaseClick={handleCaseDetail}
                selectedCaseId={selectedMapCaseId}
                className="h-[600px] xl:h-auto xl:flex-1 xl:min-h-0"
                dimPastCases={dimPastCases}
              />
            )}
          </CardContent>
        </Card>

        <aside className="xl:w-36 xl:shrink-0 xl:min-h-0 xl:overflow-y-auto xl:pr-1">
        <h2 className="hidden xl:block text-sm font-medium text-muted-foreground mb-2">測量員</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-1 gap-4 xl:gap-2 mb-6">
          {surveyorsList.map((surveyor, index) => {
            const isSelected = surveyorFilter === surveyor.name;
            const isNextAssignee = surveyor.id === nextAssigneeId;
            const isEligible = surveyor.businessAttribute === "複丈組";
            const isPointsMode = settings?.assignmentMode === "points";
            const colorStyle = surveyorColorStyle(surveyor, index);
            
            return (
              <Card
                key={surveyor.id}
                className={cn(
                  "cursor-pointer transition-all hover-elevate border-2",
                  colorStyle.card,
                  isSelected && "ring-2 ring-primary"
                )}
                onClick={() => handleSurveyorCardClick(surveyor.name)}
                data-testid={`card-surveyor-${surveyor.id}`}
              >
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2 xl:px-2.5 xl:py-1.5">
                  <div className="min-w-0">
                    <CardTitle className={cn("text-sm font-medium truncate", visOf(surveyor.name) === "hide" && "line-through opacity-60", visOf(surveyor.name) === "dim" && "opacity-60")}>{surveyor.name}</CardTitle>
                    <p className="text-xs text-muted-foreground truncate">{surveyor.businessAttribute}</p>
                  </div>
                  {visOf(surveyor.name) === "hide" ? <EyeOff className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" aria-label="已隱藏" />
                    : <User className="h-4 w-4 text-muted-foreground flex-shrink-0 xl:hidden" />}
                </CardHeader>
                <CardContent className="xl:px-2.5 xl:pb-1.5 xl:pt-0">
                  <div className="flex items-center justify-end gap-2 min-h-5 xl:min-h-0 flex-wrap">
                    {isEligible && (
                      isPointsMode ? (
                        <div className="flex items-center gap-1">
                          <span className="text-xs text-muted-foreground" data-testid={`stat-points-${surveyor.id}`}>
                            積分: {surveyor.points}
                          </span>
                          {isNextAssignee && (
                            <Badge variant="default" className="text-[10px] px-1 py-0" data-testid={`badge-next-${surveyor.id}`}>
                              下一位
                            </Badge>
                          )}
                        </div>
                      ) : (
                        isNextAssignee && (
                          <Badge variant="default" className="text-[10px] px-1 py-0" data-testid={`badge-next-${surveyor.id}`}>
                            下一位<span className="xl:hidden">承辦</span>
                          </Badge>
                        )
                      )
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
        </aside>
        </div>

        <div className="mt-6 xl:mt-1.5 text-center text-sm xl:text-[11px] text-muted-foreground shrink-0">
          <p className="xl:inline">座標資料來源：</p>
          <p className="xl:inline">國土測繪圖資服務雲 (NLSC) | 苗栗縣政府地理資訊系統</p>
        </div>
      </main>

      {/* 手機上切到電腦版時，可以切回手機版 */}
      <button
        type="button"
        onClick={() => { try { localStorage.removeItem("ms-view"); } catch { /* */ } location.reload(); }}
        className="md:hidden fixed bottom-4 right-4 z-40 rounded-full bg-primary text-primary-foreground px-4 py-2 text-sm shadow-lg"
        data-testid="button-mobile-view"
      >
        手機版
      </button>

      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="sm:max-w-sm" data-testid="shortcuts-dialog">
          <DialogHeader><DialogTitle>快捷鍵</DialogTitle></DialogHeader>
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {([
              ["N", "新增案件"],
              ["L", "請假／出差（休假、出差、上課）"],
              ["← / →", activeView === "board" ? "上一週／下一週" : "上一個月／下一個月"],
              ["T", "回到今天"],
              ["1 / 2 / 3 / 4", "月曆／排班表／地圖／列表"],
              ["/", "搜尋案件"],
              ["?", "顯示這個說明"],
            ] as const).map(([key, desc]) => (
              <Fragment key={key}>
                <kbd className="justify-self-start rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{key}</kbd>
                <span>{desc}</span>
              </Fragment>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">正在輸入文字或有視窗開著時不會作用。月曆、排班表也可以直接把案件拖到別的日期改期。</p>
        </DialogContent>
      </Dialog>

      <CaseFormDialog
        open={isFormOpen}
        onOpenChange={handleCloseForm}
        editCase={editCase}
        defaultDate={selectedDate}
        defaultSurveyor={slotDefaults?.surveyor}
        defaultTime={slotDefaults?.time}
        initialKind={formKind}
        onPostpone={(c, init) => { setPostponeInit(init ?? null); setPostponeCase(c); }}
        onOpenCase={openCaseById}
        onChangePostponeDate={(c) => setChangeDateCase(c)}
        onCancelPostpone={(c) => cancelPostpone.mutate(c.id)}
      />

      <ChangePostponeDateDialog
        open={!!changeDateCase}
        onOpenChange={(o) => !o && setChangeDateCase(null)}
        caseData={changeDateCase}
      />

      <CaseDetailDialog
        open={isDetailOpen}
        onOpenChange={setIsDetailOpen}
        caseData={detailCase}
        onEdit={handleEditFromDetail}
        onPostpone={(c) => { setPostponeInit(null); setPostponeCase(c); }}
        onOpenCase={openCaseById}
        onChangePostponeDate={(c) => setChangeDateCase(c)}
        onCancelPostpone={(c) => cancelPostpone.mutate(c.id)}
      />

      <PostponeDialog
        open={!!postponeCase}
        onOpenChange={(o) => !o && setPostponeCase(null)}
        caseData={postponeCase}
        initial={postponeInit}
        onDone={(r) => r.copy && handleCaseDetail(r.copy)}
      />

      <Dialog open={isChangelogOpen} onOpenChange={setIsChangelogOpen}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto" data-testid="dialog-changelog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" />
              更新日誌
            </DialogTitle>
            <DialogDescription>各版本新增功能與改善項目摘要</DialogDescription>
          </DialogHeader>
          <ChangelogTimeline releases={CHANGELOG} currentVersion={APP_VERSION} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
