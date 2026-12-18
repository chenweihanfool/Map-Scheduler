import { useEffect, useRef, useState } from "react";
import { AssistantNotice } from "@/components/assistant-notice";
import { DateInput } from "@/components/date-input";
import { fmtDate } from "@/lib/date-style";
import { casesOverlap, useCaseDays } from "@/lib/multiday";
import { recommendSlot, type SlotRecommendation } from "@/lib/recommend-date";
import { deleteCase, patchCase, restoreCase, StaleError, useUndoToast } from "@/lib/undo";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { CalendarClock, CalendarIcon, CalendarRange, CalendarOff, Loader2, MapPin, Plus, Scissors, Sparkles, Trash2, UsersRound, X } from "lucide-react";
import { LeaveForm } from "@/components/leave-form";
import { useWorkdays } from "@/hooks/use-workdays";
import { useNonWorkdayGuard } from "@/components/nonworkday-alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { caseLabel, completeReceiveWord } from "@/lib/receive";
import { Textarea } from "@/components/ui/textarea";
import { SectionCombobox, knownSection, UNKNOWN_SECTION_MSG } from "@/components/section-combobox";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { CASE_TYPES, type SurveyCase, type Surveyor, type SystemSettings, type SurveyorLeave, type CaseTypeRecord, type Agent, RECEIVE_WORDS, COURT_NAMES, isCourtCase, isPostponed, isPostponePending, subsOf, helpersOf, involves, isMultiDay, addDaysIso, daysBetween, coversDate, lastDateOf, MAX_CASE_DAYS } from "@shared/schema";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle, Star, Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const formSchema = z.object({
  receiveDate: z.string().optional(),
  receiveWord: z.string().optional(),
  caseNumber: z.string(), // 可留空：案件有時還沒收件
  caseType: z.string().min(1, "案件類型為必填"),
  // v2.42.0 地段只能選清單裡的段（查不到段代碼就查不到座標）；欄位下方會顯示警告與「直接新增這個段」
  section: z.string().min(1, "地段為必填").refine((v) => !!knownSection(v), ""),
  lotNumber: z.string().min(1, "地號為必填"),
  owner: z.string().optional(), // 申請人；法院案件為法院名稱
  courtDivision: z.string().optional(), // 法院案件：股別
  courtDocNo: z.string().optional(), // 法院案件：發文字號
  agent: z.string().optional(),
  surveyor: z.string().min(1, "測量員為必填"),
  surveyDate: z.string().min(1, "日期為必填"),
  endDate: z.string().optional(),   // 多日作業的最後一天
  scheduledTime: z.string().min(1, "排件時間為必填"),
  notes: z.string().optional(),
  longitude: z.number().optional().nullable(),
  latitude: z.number().optional().nullable(),
});

type FormValues = z.infer<typeof formSchema>;

interface CaseFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editCase?: SurveyCase | null;
  defaultDate?: Date;
  defaultSurveyor?: string;   // 從排班表點空格新增：預先帶入測量員與時段
  defaultTime?: string;
  initialKind?: "case" | "leave";   // 首頁「請假」按鈕直接開請假
  onPostpone?: (c: SurveyCase, initial?: { date: string; time: string }) => void;
  onOpenCase?: (id: string) => void;
  onChangePostponeDate?: (c: SurveyCase) => void;
  onCancelPostpone?: (c: SurveyCase) => void;
}

const TIME_SLOTS = ["09:00", "14:00"];

const CASE_TYPE_PREFERRED_SLOTS: Record<string, string[]> = {
  "鑑界": ["09:00"],
  "再鑑界": ["09:00"],
};

const getPreferredSlotsForCaseType = (caseType: string): string[] => {
  return CASE_TYPE_PREFERRED_SLOTS[caseType] || TIME_SLOTS;
};

// 不排件的日子：週末、國定假日、手動調整的休假（補班日照常排）
const isOffDay = (date: Date, isWorkday?: (d: string) => boolean): boolean => {
  if (isWorkday) return !isWorkday(format(date, "yyyy-MM-dd"));
  const day = date.getDay();
  return day === 0 || day === 6;
};

const findNextAvailableDate = (
  caseType: string,
  existingCases: SurveyCase[],
  startDate: Date = new Date(),
  isWorkday?: (d: string) => boolean,
): { date: string; timeSlot: string } => {
  const preferredSlots = getPreferredSlotsForCaseType(caseType);
  let checkDate = new Date(startDate);
  checkDate.setHours(0, 0, 0, 0);
  
  for (let i = 0; i < 365; i++) {
    if (!isOffDay(checkDate, isWorkday)) {
      const dateStr = format(checkDate, "yyyy-MM-dd");
      const casesOnDate = existingCases.filter(c => coversDate(c, dateStr) && !isPostponed(c));   // 延期的原案件不佔時段
      const bookedSlots = casesOnDate.flatMap(c => (c.surveyDate === dateStr ? [c.scheduledTime] : preferredSlots));   // 多日作業之後的日子整天都佔
      
      for (const slot of preferredSlots) {
        if (!bookedSlots.includes(slot)) {
          return { date: dateStr, timeSlot: slot };
        }
      }
    }
    checkDate.setDate(checkDate.getDate() + 1);
  }
  
  return { date: format(new Date(), "yyyy-MM-dd"), timeSlot: preferredSlots[0] };
};

// 非法院案件不保留股別、發文字號
const withCourtFields = (data: FormValues, multiDay = false) => {
  const court = isCourtCase(data.caseType);
  return {
    ...data,
    endDate: multiDay && data.endDate && data.endDate > data.surveyDate ? data.endDate : null,
    courtDivision: court ? data.courtDivision?.trim() || null : null,
    courtDocNo: court ? data.courtDocNo?.trim() || null : null,
  };
};

interface SurveyorRecommendation {
  surveyor: string;
  score: number;
  reasons: string[];
}

export function CaseFormDialog({ open, onOpenChange, editCase, defaultDate, defaultSurveyor, defaultTime, initialKind, onPostpone, onOpenCase, onChangePostponeDate, onCancelPostpone }: CaseFormDialogProps) {
  const { toast } = useToast();
  const isEditing = !!editCase;
  const { info: dayInfo } = useWorkdays();
  const { guard: guardWorkday, alert: workdayAlert } = useNonWorkdayGuard();
  // 新增案件或登記請假（首頁兩顆按鈕分別開啟）；編輯案件時固定為測量案件
  const [kind, setKind] = useState<"case" | "leave">("case");
  // 多日作業：平常只選一天，按「多日」才出現最後一天
  const [multiDay, setMultiDay] = useState(false);
  const { workDates } = useCaseDays();
  useEffect(() => {
    if (open) setKind(initialKind ?? "case");
  }, [open, initialKind]);
  const [pastMove, setPastMove] = useState<FormValues | null>(null);   // 已過的案件改日期：先問要不要改用延期
  const pastMoveOk = useRef(false);
  const isLeave = !isEditing && kind === "leave";
  // 連件：子件的案號、類型、地段、地號（其餘欄位與主件共用）
  type SubRow = { caseNumber: string; caseType: string; section: string; lotNumber: string };
  const [subRows, setSubRows] = useState<SubRow[]>([]);
  const setSub = (i: number, patch: Partial<SubRow>) => setSubRows((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // 連件案號遞增：建物（收件字 82）每件 +10，其他（收件字 80、81）每件 +100；沒有收件字時看類型是否含「建物」
  const [subCount, setSubCount] = useState(1);
  const subStep = () => {
    const word = (form.getValues("receiveWord") || "").trim();
    if (/^82/.test(word)) return 10;
    if (/^8[01]/.test(word)) return 100;
    return /建物/.test(form.getValues("caseType") || "") ? 10 : 100;
  };
  const addSubs = (n: number) => {
    const count = Math.max(1, Math.min(30, Math.floor(n) || 1));
    const last = [form.getValues("caseNumber"), ...subRows.map((r) => r.caseNumber)].map((x) => (x || "").trim()).filter(Boolean).pop() || "";
    const base = /^\d+$/.test(last) ? Number(last) : NaN, step = subStep();
    const type = form.getValues("caseType") || "", section = form.getValues("section") || "";
    setSubRows((rows) => [...rows, ...Array.from({ length: count }, (_, i) => ({
      caseNumber: Number.isNaN(base) ? "" : String(base + step * (i + 1)),
      caseType: type, section, lotNumber: "",
    }))]);
  };
  // 協辦：同一件由多人前往時，另外勾選協辦的測量員（案件只有一筆，主辦是上面的測量員）
  const [helpers, setHelpers] = useState<string[]>([]);
  const [helperPick, setHelperPick] = useState(false);
  const helpersPayload = () => { const h = helpers.filter((x) => x && x !== form.getValues("surveyor")); return h.length ? h : null; };
  const subsPayload = () => subRows
    .map((r) => ({ caseNumber: r.caseNumber.trim(), caseType: r.caseType, landParcel: `${r.section.trim()}${r.lotNumber.trim()}` }))
    .filter((r) => r.caseNumber || r.landParcel);
  const [suggestedSurveyor, setSuggestedSurveyor] = useState<Surveyor | null>(null);
  const [assignmentMode, setAssignmentMode] = useState<string>("sequential");
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const undoToast = useUndoToast();
  // 存檔時發現別人已經改過：stale 是對方存的最新內容
  const [stale, setStale] = useState<SurveyCase | null>(null);
  const overwrite = useRef(false);   // 使用者選了「仍以我的內容儲存」：下一次存檔不比對

  const { data: surveyorsList = [] } = useQuery<Surveyor[]>({
    queryKey: ["/api/surveyors"],
  });

  const { data: allCases = [] } = useQuery<SurveyCase[]>({
    queryKey: ["/api/cases"],
    enabled: open,
  });

  const { data: allLeaves = [] } = useQuery<SurveyorLeave[]>({
    queryKey: ["/api/leaves"],
    enabled: open && !isEditing,
  });

  // 依測量員推薦日期：手動改過日期或時間後就不再自動覆蓋，只顯示推薦讓使用者自己套用
  const scheduleTouched = useRef(false);
  const [slotRec, setSlotRec] = useState<SlotRecommendation | null>(null);

  const { data: dynamicCaseTypes = [] } = useQuery<CaseTypeRecord[]>({
    queryKey: ["/api/case-types"],
    enabled: open,
  });

  // 代理人資訊（系統設定維護），代理人欄位可直接選，也可自行輸入
  const { data: agentsList = [] } = useQuery<Agent[]>({
    queryKey: ["/api/agents"],
    enabled: open,
  });

  const getDefaultSurveyDate = () => {
    if (editCase?.surveyDate) return editCase.surveyDate;
    if (defaultDate) return format(defaultDate, "yyyy-MM-dd");
    return "";
  };

  const parseLandParcel = (landParcel: string) => {
    // Try to match format with "地號" suffix first (e.g., "苑裡鎮苑東段184地號")
    const matchWithSuffix = landParcel.match(/^(.+段)(\d+地號.*)$/);
    if (matchWithSuffix) {
      return { section: matchWithSuffix[1], lotNumber: matchWithSuffix[2] };
    }
    // Try to match format without "地號" suffix (e.g., "苑裡鎮芎蕉坑段1", "通霄鎮上坪段100")
    const matchWithoutSuffix = landParcel.match(/^(.+段)(\d+.*)$/);
    if (matchWithoutSuffix) {
      return { section: matchWithoutSuffix[1], lotNumber: matchWithoutSuffix[2] };
    }
    // Try to match township + section format (e.g., "通霄鎮上坪段")
    const matchTownshipSection = landParcel.match(/^([\u4e00-\u9fa5]+[鎮鄉市區][\u4e00-\u9fa5]+段)(.*)$/);
    if (matchTownshipSection) {
      return { section: matchTownshipSection[1], lotNumber: matchTownshipSection[2] };
    }
    // Fallback: if it contains digits at end, try to split there
    const fallbackMatch = landParcel.match(/^(.+?)(\d+.*)$/);
    if (fallbackMatch && fallbackMatch[1].length > 0) {
      return { section: fallbackMatch[1], lotNumber: fallbackMatch[2] };
    }
    // Final fallback: return the full string as section if no match
    return { section: landParcel, lotNumber: "" };
  };

  const getDefaultSection = () => {
    if (editCase?.landParcel) {
      return parseLandParcel(editCase.landParcel).section;
    }
    return "";
  };

  const getDefaultLotNumber = () => {
    if (editCase?.landParcel) {
      return parseLandParcel(editCase.landParcel).lotNumber;
    }
    return "";
  };

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      receiveDate: editCase?.receiveDate ?? "",
      receiveWord: editCase?.receiveWord ?? "",
      caseNumber: editCase?.caseNumber ?? "",
      caseType: editCase?.caseType ?? "鑑界",
      section: getDefaultSection(),
      lotNumber: getDefaultLotNumber(),
      surveyor: editCase?.surveyor ?? "",
      surveyDate: getDefaultSurveyDate(),
      endDate: editCase?.endDate ?? "",
      scheduledTime: editCase?.scheduledTime ?? "",
      notes: editCase?.notes ?? "",
      longitude: editCase?.longitude ?? null,
      latitude: editCase?.latitude ?? null,
    },
  });

  const watchedSurveyDate = form.watch("surveyDate");
  const watchedSurveyor = form.watch("surveyor");
  const watchedScheduledTime = form.watch("scheduledTime");
  const watchedSection = form.watch("section");
  const watchedLotNumber = form.watch("lotNumber");

  useEffect(() => {
    if (!open || isEditing || !watchedSurveyor) { setSlotRec(null); return; }
    const rec = recommendSlot({ surveyor: watchedSurveyor, cases: allCases, leaves: allLeaves, isWorkday: (d) => dayInfo(d).workday });
    setSlotRec(rec);
    if (rec && !defaultDate && !scheduleTouched.current) {
      form.setValue("surveyDate", rec.date);
      form.setValue("scheduledTime", rec.time);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEditing, watchedSurveyor, allCases, allLeaves, dayInfo, defaultDate]);

  const caseTypeOptions = dynamicCaseTypes.length > 0 
    ? dynamicCaseTypes.map(t => t.name) 
    : [...CASE_TYPES];

  const { data: recommendationData } = useQuery<{ recommendations: SurveyorRecommendation[] }>({
    queryKey: ["/api/cases/recommend-surveyor", watchedSection, watchedLotNumber],
    queryFn: async () => {
      if (!watchedSection || !watchedLotNumber) return { recommendations: [] };
      const params = new URLSearchParams({ section: watchedSection, lotNumber: watchedLotNumber });
      const res = await fetch(`/api/cases/recommend-surveyor?${params}`);
      if (!res.ok) return { recommendations: [] };
      return res.json();
    },
    enabled: open && !!watchedSection && !!watchedLotNumber,
    staleTime: 5000,
  });

  const recommendations = recommendationData?.recommendations ?? [];

  const { data: leavesOnDate = [] } = useQuery<SurveyorLeave[]>({
    queryKey: ["/api/leaves/date", watchedSurveyDate],
    queryFn: async () => {
      if (!watchedSurveyDate) return [];
      const res = await fetch(`/api/leaves/date/${watchedSurveyDate}`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open && !!watchedSurveyDate,
  });

  const watchedEndDate = form.watch("endDate");
  // 多日作業：整段期間（第一天到最後一天）都要檢查
  const formRange = { surveyDate: watchedSurveyDate, endDate: multiDay ? watchedEndDate || null : null, scheduledTime: watchedScheduledTime || "09:00" };
  const rangeMulti = !!watchedSurveyDate && isMultiDay(formRange);
  const isSurveyorOnLeave = !!(watchedSurveyor && (rangeMulti
    ? allLeaves.some((l) => l.surveyorName === watchedSurveyor && l.startDatetime <= `${lastDateOf(formRange)} 23:59` && l.endDatetime >= `${watchedSurveyDate} 00:00`)
    : leavesOnDate.some(l => l.surveyorName === watchedSurveyor)));
  
  // Check if the same surveyor already has a case at the same time slot
  // Different surveyors CAN have cases in the same time slot
  const isTimeSlotFull = !!(watchedSurveyDate && watchedScheduledTime && watchedSurveyor &&
    allCases.filter(c => 
      (rangeMulti || isMultiDay(c)
        ? casesOverlap(formRange, c)   // 有多日作業時：同一個半天就算重疊
        : c.surveyDate === watchedSurveyDate && c.scheduledTime === watchedScheduledTime) &&
      involves(c, watchedSurveyor) &&   // 主辦或協辦都算
      !isPostponed(c) &&
      (!isEditing || c.id !== editCase?.id)
    ).length > 0);

  const hasValidationWarnings = isSurveyorOnLeave || isTimeSlotFull;
  // 協辦的人請假或同時段已有案件：只提醒，不擋存檔
  const helperIssues = !watchedSurveyDate ? [] : helpers.filter((h) => h !== watchedSurveyor).flatMap((h) => {
    const out: string[] = [];
    const leave = allLeaves.some((l) => l.surveyorName === h && l.startDatetime <= `${lastDateOf(formRange)} ${rangeMulti ? "23:59" : watchedScheduledTime || "23:59"}` && l.endDatetime >= `${watchedSurveyDate} ${rangeMulti ? "00:00" : watchedScheduledTime || "00:00"}`);
    if (leave) out.push(`協辦 ${h} ${rangeMulti ? "這段期間" : "這個時間"}請假`);
    const busy = allCases.find((c) => involves(c, h) && !isPostponed(c) && (!isEditing || c.id !== editCase?.id) &&
      (rangeMulti || isMultiDay(c) ? casesOverlap(formRange, c) : c.surveyDate === watchedSurveyDate && c.scheduledTime === watchedScheduledTime));
    if (busy) out.push(`協辦 ${h} ${rangeMulti ? "這段期間" : "這個時段"}已有「${busy.caseType} ${busy.landParcel}」`);
    return out;
  });

  const { data: suggestedData, refetch: refetchSuggested } = useQuery<{ surveyor: Surveyor | null; mode: string }>({
    queryKey: ["/api/surveyors/next/suggested", watchedSurveyDate],
    queryFn: async () => {
      const url = watchedSurveyDate 
        ? `/api/surveyors/next/suggested?date=${watchedSurveyDate}`
        : "/api/surveyors/next/suggested";
      const res = await fetch(url);
      if (!res.ok) throw new Error("Failed to fetch suggested surveyor");
      return res.json();
    },
    enabled: open && !isEditing,
    staleTime: 0,
  });

  const hasSmartRecommendations = recommendations.length > 0;

  useEffect(() => {
    if (suggestedData) {
      setSuggestedSurveyor(suggestedData.surveyor);
      setAssignmentMode(suggestedData.mode);
      if (!isEditing && !defaultSurveyor && suggestedData.surveyor && isInitialLoad && !hasSmartRecommendations) {
        form.setValue("surveyor", suggestedData.surveyor.name);
      }
    }
  }, [suggestedData, isEditing, isInitialLoad, hasSmartRecommendations]);

  useEffect(() => {
    if (!isEditing && !defaultSurveyor && hasSmartRecommendations && recommendations[0]) {
      form.setValue("surveyor", recommendations[0].surveyor);
    }
  }, [hasSmartRecommendations, recommendations, isEditing]);

  useEffect(() => {
    if (open) {
      setIsInitialLoad(true);
      scheduleTouched.current = false;
      overwrite.current = false;
      const initialSurveyor = isEditing 
        ? (editCase?.surveyor ?? "") 
        : (defaultSurveyor ?? "");
      
      const parsed = editCase?.landParcel ? parseLandParcel(editCase.landParcel) : { section: "", lotNumber: "" };
      
      const fallbackType = caseTypeOptions.length > 0 ? caseTypeOptions[0] : "鑑界";
      const defaultCaseType = editCase?.caseType ?? fallbackType;
      let surveyDate = getDefaultSurveyDate();
      let scheduledTime = editCase?.scheduledTime ?? "";
      
      // Only use suggested date/time if NOT editing AND no defaultDate is provided
      if (!isEditing && !defaultDate && allCases.length >= 0) {
        const suggested = findNextAvailableDate(defaultCaseType, allCases, new Date(), (d) => dayInfo(d).workday);
        surveyDate = suggested.date;
        scheduledTime = suggested.timeSlot;
      } else if (!isEditing && defaultDate && !scheduledTime) {
        // When clicking a calendar day, default to morning slot
        scheduledTime = defaultTime ?? "09:00";   // 時間欄是 HH:MM 格式，舊版帶「上午 09:00」會顯示成空白
      }
      
      setMultiDay(!!editCase && isMultiDay(editCase));
      setHelpers(editCase ? helpersOf(editCase) : []);
      setHelperPick(false);
      setSubRows(subsOf(editCase ?? {}).map((x) => {
        const p = parseLandParcel(x.landParcel);
        return { caseNumber: x.caseNumber, caseType: x.caseType, section: p.section, lotNumber: p.lotNumber };
      }));
      form.reset({
        receiveDate: editCase?.receiveDate ?? "",
        receiveWord: editCase?.receiveWord ?? "",
        caseNumber: editCase?.caseNumber ?? "",
        caseType: defaultCaseType,
        section: parsed.section,
        lotNumber: parsed.lotNumber,
        owner: editCase?.owner ?? "",
        courtDivision: editCase?.courtDivision ?? "",
        courtDocNo: editCase?.courtDocNo ?? "",
        agent: editCase?.agent ?? "",
        surveyor: initialSurveyor,
        surveyDate,
        endDate: editCase && isMultiDay(editCase) ? editCase.endDate ?? "" : "",
        scheduledTime,
        notes: editCase?.notes ?? "",
        longitude: editCase?.longitude ?? null,
        latitude: editCase?.latitude ?? null,
      });
      
      if (!isEditing) {
        refetchSuggested();
      }
      
      setTimeout(() => setIsInitialLoad(false), 100);
    }
  }, [open, editCase, defaultDate, defaultSurveyor, defaultTime]);

  const watchedCaseType = form.watch("caseType");
  const isCourt = isCourtCase(watchedCaseType);
  // 切換成法院案件且申請人空白時，預設苗栗地方法院
  useEffect(() => {
    if (open && isCourt && !form.getValues("owner")) form.setValue("owner", COURT_NAMES[0]);
  }, [open, isCourt]);
  // 法院名稱選單：預設兩個法院，加上曾經填過的
  const courtOptions = Array.from(new Set([
    ...COURT_NAMES,
    ...allCases.filter((c) => isCourtCase(c.caseType) && c.owner).map((c) => c.owner!.trim()),
  ])).filter(Boolean);

  const { data: settings } = useQuery<SystemSettings>({
    queryKey: ["/api/settings"],
    enabled: open && !isEditing,
  });

  const createMutation = useMutation({
    mutationFn: async (data: FormValues) => {
      const { section, lotNumber, ...rest } = withCourtFields(data, multiDay);
      const landParcel = `${section}${lotNumber}`;
      const response = await apiRequest("POST", "/api/cases", { ...rest, landParcel, subs: subsPayload(), helpers: helpersPayload() });
      const result = await response.json();
      
      const selectedSurveyor = surveyorsList.find(s => s.name === data.surveyor);
      if (selectedSurveyor && selectedSurveyor.businessAttribute === "複丈組") {
        await apiRequest("PATCH", "/api/settings", {
          lastAssignedSurveyorId: selectedSurveyor.id,
        });
        
        if (assignmentMode === "points" && settings?.caseTypeWeights) {
          const weights = settings.caseTypeWeights as Record<string, number>;
          const weight = weights[data.caseType] ?? 1;
          await apiRequest("POST", `/api/surveyors/${selectedSurveyor.id}/add-points`, {
            points: weight,
          });
        }
      }
      
      return result as { coordinateWarning?: string };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      queryClient.invalidateQueries({ queryKey: ["/api/surveyors"] });
      queryClient.invalidateQueries({ queryKey: ["/api/surveyors/next/suggested"] });
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      
      if (data.coordinateWarning) {
        toast({
          title: "案件已新增（無座標）",
          description: data.coordinateWarning,
          variant: "default",
        });
      } else {
        toast({
          title: "案件已新增",
          description: "測量案件已成功建立，座標已自動取得",
        });
      }
      form.reset();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      toast({
        title: "新增失敗",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (data: FormValues) => {
      const { section, lotNumber, ...rest } = withCourtFields(data, multiDay);
      const landParcel = `${section}${lotNumber}`;
      // 帶上開啟時的最後修改時間；若別人在這段期間改過，會丟出 StaleError 讓使用者選擇
      return patchCase(editCase!.id, { ...rest, landParcel, subs: subsPayload(), helpers: helpersPayload() }, overwrite.current ? null : editCase?.updatedAt);
    },
    onSuccess: () => {
      setStale(null);
      overwrite.current = false;
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      toast({
        title: "案件已更新",
        description: "測量案件資料已成功更新",
      });
      form.reset();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      if (error instanceof StaleError) { setStale(error.current); return; }
      toast({
        title: "更新失敗",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => deleteCase(editCase!.id),
    onSuccess: (row) => {
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      if (row) undoToast("案件已刪除", `${caseLabel(row)} ${row.landParcel}`, () => restoreCase(row));
      else toast({ title: "案件已刪除" });
      setConfirmDeleteOpen(false);
      form.reset();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      toast({
        title: "刪除失敗",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // 拆件：子件變成獨立案件（沿用主件目前的其他欄位），並從主件移除
  const splitMutation = useMutation({
    mutationFn: async (i: number) => {
      const row = subRows[i];
      const { section, lotNumber, ...rest } = withCourtFields(form.getValues(), multiDay);
      await apiRequest("POST", "/api/cases", {
        ...rest,
        caseNumber: row.caseNumber.trim(),
        caseType: row.caseType || rest.caseType,
        landParcel: `${row.section.trim()}${row.lotNumber.trim()}`,
        subs: [],
      });
      const remaining = subRows.filter((_, j) => j !== i);
      await apiRequest("PATCH", `/api/cases/${editCase!.id}`, {
        subs: remaining.map((r) => ({ caseNumber: r.caseNumber.trim(), caseType: r.caseType, landParcel: `${r.section.trim()}${r.lotNumber.trim()}` })),
      });
      return { remaining, row };
    },
    onSuccess: ({ remaining, row }) => {
      setSubRows(remaining);
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      toast({ title: `已拆件：${row.caseNumber || row.lotNumber || "這一件"} 成為獨立案件` });
    },
    onError: (error: Error) => toast({ title: "拆件失敗", description: error.message, variant: "destructive" }),
  });

  const onSubmit = (data: FormValues) => {
    const badSub = subRows.findIndex((r) => (r.section.trim() || r.lotNumber.trim()) && !knownSection(r.section));
    if (badSub >= 0) {
      toast({ title: `連件第 ${badSub + 1} 筆：${UNKNOWN_SECTION_MSG}`, description: "可以在那一筆的地段欄位下方按「直接新增這個段」", variant: "destructive" });
      return;
    }
    if (multiDay && !(data.endDate && data.endDate > data.surveyDate)) {
      form.setError("endDate", { message: "多日作業的最後一天要晚於第一天（只做一天請關掉「多日」）" });
      return;
    }
    const save = () => (isEditing ? updateMutation.mutate(data) : createMutation.mutate(data));
    /* 已經過的案件改到別天：多半是要延期卻按成改日期。先提醒改用延期（原日期留紀錄、另建新案件），也可以「仍要更改」 */
    if (isEditing && editCase && !pastMoveOk.current && !isPostponed(editCase) && onPostpone && editCase.surveyDate < format(new Date(), "yyyy-MM-dd") && data.surveyDate !== editCase.surveyDate) {
      setPastMove(data);
      return;
    }
    pastMoveOk.current = false;
    // 修改時日期沒變就不再提醒（例 已排在假日的案件只改備註）
    if (isEditing && editCase?.surveyDate === data.surveyDate && (editCase?.endDate ?? "") === (multiDay ? data.endDate ?? "" : "")) save();
    else guardWorkday(data.surveyDate, save);
  };

  const isPending = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold flex items-center gap-2">
            {isLeave ? <CalendarOff className="h-5 w-5 text-red-600 dark:text-red-400" /> : <MapPin className="h-5 w-5 text-primary" />}
            {isEditing ? "編輯測量案件" : isLeave ? "登記休假／出差／上課" : "新增測量案件"}
          </DialogTitle>
          <DialogDescription>
            {isEditing 
              ? "修改測量案件資料，系統會自動重新查詢座標位置" 
              : isLeave
                ? "這段期間系統會自動排除該測量員，不會排入案件"
                : "填寫測量案件資料，系統會自動從地政資料服務查詢座標位置"
            }
          </DialogDescription>
        </DialogHeader>

        {isEditing && editCase && (isPostponed(editCase) || editCase.postponedFromId) && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 px-3 py-2 text-sm flex flex-wrap gap-x-4 gap-y-1" data-testid="form-postpone-info">
            {isPostponed(editCase) && <span><b>{isPostponePending(editCase) ? "延期・未排日期" : "延期"}</b>　理由：{editCase.postponeReason || "（未填）"}</span>}
            {editCase.postponedToId && (
              <button type="button" className="text-amber-700 dark:text-amber-400 hover:underline" onClick={() => { onOpenChange(false); onOpenCase?.(editCase.postponedToId!); }}>
                已延期至 {fmtDate(editCase.postponedToDate)} {editCase.postponedToTime} →
              </button>
            )}
            {editCase.postponedFromId && (
              <button type="button" className="text-amber-700 dark:text-amber-400 hover:underline" onClick={() => { onOpenChange(false); onOpenCase?.(editCase.postponedFromId!); }}>
                ← 由 {fmtDate(editCase.postponedFromDate)} {editCase.postponedFromTime} 延期而來
              </button>
            )}
          </div>
        )}

        {isLeave ? (
          <LeaveForm
            open={open && isLeave}
            defaultDate={defaultDate ? format(defaultDate, "yyyy-MM-dd") : undefined}
            onDone={() => onOpenChange(false)}
            onCancel={() => onOpenChange(false)}
          />
        ) : (
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="receiveDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>收件日期</FormLabel>
                    <FormControl>
                      <DateInput value={field.value ?? ""} onChange={field.onChange} data-testid="input-receive-date" />
                    </FormControl>
                    {field.value && (
                      <p className="text-xs text-muted-foreground">{fmtDate(field.value, { long: true, weekday: true })}</p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="receiveWord"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>收件字</FormLabel>
                    <FormControl>
                      <Input
                        list="receive-word-options"
                        placeholder="輸入 81 或從清單選擇"
                        autoComplete="off"
                        {...field}
                        onChange={(e) => {
                          // 只在往前輸入時補全，刪除時不補，才能把收件字清掉或改掉
                          const v = e.target.value;
                          field.onChange(v.length > (field.value?.length ?? 0) ? completeReceiveWord(v) : v);
                        }}
                        data-testid="input-receive-word"
                      />
                    </FormControl>
                    <datalist id="receive-word-options">
                      {RECEIVE_WORDS.map((w) => (
                        <option key={w} value={w} />
                      ))}
                    </datalist>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="caseNumber"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>案號</FormLabel>
                    <FormControl>
                      <Input 
                        placeholder="例: 2400（未收件可留空）" 
                        {...field} 
                        data-testid="input-case-number"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="caseType"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>案件類型 <span className="text-destructive">*</span></FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger data-testid="select-case-type">
                          <SelectValue placeholder="選擇類型" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {caseTypeOptions.map((type) => (
                          <SelectItem key={type} value={type}>{type}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="section"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>地段 <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <SectionCombobox
                        {...field}
                        placeholder="段代碼或段名，例: 0357、苑東"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="lotNumber"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>地號 <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input 
                        placeholder="例: 184地號" 
                        {...field}
                        data-testid="input-lot-number"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* 連件 */}
            <div className="space-y-2" data-testid="linked-cases">
              {subRows.length > 0 && (
                <div className="rounded-lg border p-3 space-y-2 bg-muted/30">
                  <div className="text-sm font-medium">連件（共用申請人、代理人、收件、測量員、排定日期時間、備註）</div>
                  {subRows.map((row, i) => (
                    <div key={i} className="grid grid-cols-[1fr_1fr_1.4fr_1fr_auto] gap-2 items-center" data-testid={`sub-row-${i}`}>
                      <Input value={row.caseNumber} onChange={(e) => setSub(i, { caseNumber: e.target.value })} placeholder={`第 ${i + 2} 件案號`} className="h-9" data-testid={`input-sub-number-${i}`} />
                      <Select value={row.caseType} onValueChange={(v) => setSub(i, { caseType: v })}>
                        <SelectTrigger className="h-9" data-testid={`select-sub-type-${i}`}><SelectValue placeholder="類型" /></SelectTrigger>
                        <SelectContent>
                          {caseTypeOptions.map((type) => <SelectItem key={type} value={type}>{type}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <SectionCombobox value={row.section} onChange={(v) => setSub(i, { section: v })} placeholder="地段" className="h-9" />
                      <Input value={row.lotNumber} onChange={(e) => setSub(i, { lotNumber: e.target.value })} placeholder="地號" className="h-9" data-testid={`input-sub-lot-${i}`} />
                      <div className="flex">
                        {isEditing && (
                          <Button type="button" variant="ghost" size="icon" className="h-8 w-8" title="拆件：變成獨立案件" disabled={splitMutation.isPending}
                            onClick={() => { if (confirm("把這一件拆成獨立案件？（沿用主件目前的申請人、代理人、測量員、日期等）")) splitMutation.mutate(i); }}
                            data-testid={`button-split-${i}`}>
                            <Scissors className="h-4 w-4" />
                          </Button>
                        )}
                        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" title="移除這一件" onClick={() => setSubRows((rows) => rows.filter((_, j) => j !== i))} data-testid={`button-remove-sub-${i}`}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">第 1 件為上方的主件；連件算 1 件排件量，座標只查主件。</p>
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm">{subRows.length ? "再加" : "連件"}</span>
                <Input type="number" min={1} max={30} value={subCount} onChange={(e) => setSubCount(Number(e.target.value))} className="h-8 w-16" data-testid="input-sub-count" />
                <span className="text-sm">件</span>
                <Button type="button" variant="outline" size="sm" onClick={() => addSubs(subCount)} data-testid="button-add-sub">
                  <Plus className="h-4 w-4 mr-1" />
                  產生連件
                </Button>
                <span className="text-xs text-muted-foreground">案號自動遞增：建物（收件字 82）每件 +10，其他每件 +100，產生後仍可修改</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="owner"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{isCourt ? "法院" : "申請人"}</FormLabel>
                    <FormControl>
                      <Input 
                        placeholder={isCourt ? "選擇或輸入法院名稱" : "例: 王大明"}
                        list={isCourt ? "court-options" : undefined}
                        autoComplete="off"
                        {...field}
                        value={field.value || ""}
                        data-testid="input-owner"
                      />
                    </FormControl>
                    {isCourt && (
                      <datalist id="court-options">
                        {courtOptions.map((n) => <option key={n} value={n} />)}
                      </datalist>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="agent"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>代理人</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="例: 吳月雲（選填）"
                        list="agent-options"
                        autoComplete="off"
                        {...field}
                        value={field.value || ""}
                        data-testid="input-agent"
                      />
                    </FormControl>
                    <datalist id="agent-options">
                      {agentsList.map((a) => (
                        <option key={a.id} value={a.name}>
                          {[a.tel, a.mobile].filter(Boolean).join("　")}
                        </option>
                      ))}
                    </datalist>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {isCourt && (
              <div className="grid grid-cols-2 gap-4" data-testid="court-fields">
                <FormField
                  control={form.control}
                  name="courtDivision"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>股別</FormLabel>
                      <FormControl>
                        <Input placeholder="例: 民信" {...field} value={field.value || ""} data-testid="input-court-division" />
                      </FormControl>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="courtDocNo"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>發文字號</FormLabel>
                      <FormControl>
                        <Input placeholder="例: 674" {...field} value={field.value || ""} data-testid="input-court-doc-no" />
                      </FormControl>
                    </FormItem>
                  )}
                />
              </div>
            )}

            {recommendations.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30 p-3 space-y-2" data-testid="recommendation-panel">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-medium text-amber-800 dark:text-amber-300">
                    <Star className="h-4 w-4 fill-amber-500 text-amber-500" />
                    智慧推薦承辦人
                  </div>
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button type="button" className="text-amber-600 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-200">
                          <Info className="h-4 w-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="left" className="max-w-[280px] text-xs leading-relaxed">
                        <p className="font-medium mb-1">推薦邏輯說明：</p>
                        <p>• 相同地號：+10 分</p>
                        <p>• 鄰近地號（±10號）：+5 分</p>
                        <p>• 需同時填寫地段與地號才會觸發</p>
                        <p className="mt-1 text-muted-foreground">無匹配時回退至順序/積分模式</p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </div>
                <div className="text-xs text-amber-700/70 dark:text-amber-400/60">
                  依相同地號(+10分)及鄰近±10號(+5分)歷史紀錄推薦
                </div>
                {recommendations.map((rec, idx) => (
                  <div 
                    key={rec.surveyor} 
                    className="flex items-start gap-2 text-sm cursor-pointer hover:bg-amber-100 dark:hover:bg-amber-900/40 rounded p-1.5 -mx-1.5 transition-colors"
                    onClick={() => form.setValue("surveyor", rec.surveyor)}
                    data-testid={`recommendation-${idx}`}
                  >
                    <Badge variant={idx === 0 ? "default" : "outline"} className="shrink-0 mt-0.5">
                      {idx === 0 ? "最佳" : `#${idx + 1}`}
                    </Badge>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{rec.surveyor}</span>
                        <span className="text-xs text-amber-600 dark:text-amber-400">{rec.score}分</span>
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {rec.reasons.slice(0, 3).map((reason, i) => (
                          <div key={i}>• {reason}</div>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="surveyor"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-2">
                      {helpers.length ? "主辦" : "測量員"} <span className="text-destructive">*</span>
                      <Button
                        type="button"
                        variant={helpers.length || helperPick ? "default" : "outline"}
                        size="sm"
                        className="h-6 px-2 text-xs ml-auto order-last"
                        aria-pressed={helperPick}
                        title="同一件要由多人前往時，加上協辦的測量員（案件只會有一筆）"
                        onClick={() => setHelperPick((v) => !v)}
                        data-testid="button-helpers"
                      >
                        <UsersRound className="h-3 w-3 mr-1" />協辦{helpers.length ? ` ${helpers.length}` : ""}
                      </Button>
                      {!isEditing && hasSmartRecommendations && (
                        <Badge variant="outline" className="text-xs font-normal text-amber-700 border-amber-300 dark:text-amber-400 dark:border-amber-700">
                          <Star className="h-3 w-3 mr-1 fill-amber-500 text-amber-500" />
                          地段推薦
                        </Badge>
                      )}
                      {!isEditing && !hasSmartRecommendations && suggestedSurveyor && (
                        <Badge variant="outline" className="text-xs font-normal">
                          <Sparkles className="h-3 w-3 mr-1" />
                          {assignmentMode === "sequential" ? "順序建議" : "積分建議"}
                        </Badge>
                      )}
                    </FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger data-testid="select-surveyor">
                          <SelectValue placeholder="選擇測量員" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {surveyorsList.map((s) => {
                          const rec = recommendations.find(r => r.surveyor === s.name);
                          return (
                            <SelectItem key={s.id} value={s.name}>
                              <div className="flex items-center gap-2">
                                {rec && (
                                  <Star className="h-3 w-3 fill-amber-500 text-amber-500 shrink-0" />
                                )}
                                {s.name}
                                {s.businessAttribute !== "複丈組" && (
                                  <span className="text-xs text-muted-foreground">({s.businessAttribute})</span>
                                )}
                                {suggestedSurveyor?.id === s.id && !rec && (
                                  <Sparkles className="h-3 w-3 text-primary" />
                                )}
                              </div>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                    {(helperPick || helpers.length > 0) && (
                      <div className="rounded-md border border-dashed p-2 space-y-1.5" data-testid="helpers-panel">
                        <div className="text-xs text-muted-foreground">{helperPick ? "點選協辦的測量員（可多選），月曆上會一起顯示在這件" : "協辦："}</div>
                        <div className="flex flex-wrap gap-1.5">
                          {(helperPick ? surveyorsList.map((s) => s.name).filter((n) => n !== field.value) : helpers).map((n) => {
                            const on = helpers.includes(n);
                            return (
                              <button
                                key={n}
                                type="button"
                                onClick={() => setHelpers((h) => (on ? h.filter((x) => x !== n) : [...h, n]))}
                                className={cn("h-7 px-2.5 rounded-full border text-xs inline-flex items-center gap-1 transition-colors", on ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted")}
                                aria-pressed={on}
                                data-testid={`helper-${n}`}
                              >
                                {n}{on && <X className="h-3 w-3" />}
                              </button>
                            );
                          })}
                          {helperPick && helpers.length > 0 && (
                            <button type="button" onClick={() => setHelperPick(false)} className="h-7 px-2.5 text-xs text-primary">完成</button>
                          )}
                        </div>
                      </div>
                    )}
                    {!isEditing && hasSmartRecommendations && (
                      <p className="text-xs text-muted-foreground">
                        依據地段歷史自動推薦，可手動變更
                      </p>
                    )}
                    {!isEditing && !hasSmartRecommendations && suggestedSurveyor && (
                      <p className="text-xs text-muted-foreground">
                        無地段歷史，依{assignmentMode === "sequential" ? "順序" : "積分"}模式推薦
                      </p>
                    )}
                    {!isEditing && !hasSmartRecommendations && suggestedData && !suggestedData.surveyor && (
                      <p className="text-xs text-muted-foreground">
                        當日所有複丈組測量員皆請假，請手動選擇
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="surveyDate"
                render={({ field }) => (
                  <FormItem className="flex flex-col">
                    <div className="flex items-center justify-between gap-2">
                      <FormLabel>{multiDay ? "第一天" : "日期"} <span className="text-destructive">*</span></FormLabel>
                      <Button
                        type="button"
                        variant={multiDay ? "default" : "outline"}
                        size="sm"
                        className="h-6 px-2 text-xs"
                        aria-pressed={multiDay}
                        title="大案件需要好幾天作業時，改選第一天到最後一天"
                        onClick={() => {
                          const on = !multiDay;
                          setMultiDay(on);
                          form.clearErrors("endDate");
                          // 打開時預設到下一個工作日
                          if (on && field.value && !(form.getValues("endDate")! > field.value)) {
                            let d = addDaysIso(field.value, 1);
                            for (let i = 0; i < 14 && !dayInfo(d).workday; i++) d = addDaysIso(d, 1);
                            form.setValue("endDate", d);
                          }
                        }}
                        data-testid="button-multi-day"
                      >
                        <CalendarRange className="h-3 w-3 mr-1" />多日
                      </Button>
                    </div>
                    <FormControl>
                      <DateInput value={field.value} onChange={(v) => {
                        scheduleTouched.current = true;
                        // 多日：改第一天時最後一天跟著平移，天數不變
                        const end = form.getValues("endDate");
                        if (multiDay && field.value && v && end) form.setValue("endDate", addDaysIso(end, daysBetween(field.value, v)));
                        field.onChange(v);
                      }} data-testid="input-survey-date" />
                    </FormControl>
                    {field.value && <p className="text-xs text-muted-foreground">{fmtDate(field.value, { long: true, weekday: true })}</p>}
                    {multiDay && (
                      <FormField
                        control={form.control}
                        name="endDate"
                        render={({ field: endField }) => (
                          <div className="space-y-1 pt-1" data-testid="multi-day-end">
                            <div className="text-sm font-medium">最後一天</div>
                            <DateInput value={endField.value ?? ""} onChange={(v) => { form.clearErrors("endDate"); endField.onChange(v); }} data-testid="input-end-date" />
                            {endField.value && endField.value > field.value && (() => {
                              const n = workDates({ surveyDate: field.value, endDate: endField.value, scheduledTime: "" }).length;
                              return (
                                <p className="text-xs text-muted-foreground">
                                  {fmtDate(endField.value, { long: true, weekday: true })}・共 <b className="text-foreground">{n}</b> 個工作天
                                  {daysBetween(field.value, endField.value) >= MAX_CASE_DAYS && `（最多 ${MAX_CASE_DAYS} 天）`}
                                </p>
                              );
                            })()}
                            <FormMessage />
                          </div>
                        )}
                      />
                    )}
                    {slotRec && (
                      <div className="text-xs leading-6" data-testid="slot-recommendation">
                        <Sparkles className="inline h-3 w-3 mr-1 -mt-0.5 text-primary" />
                        <span className="text-muted-foreground">
                          {watchedSurveyor} 最近空檔：<b className="text-foreground whitespace-nowrap">{fmtDate(slotRec.date, { weekday: true })} {slotRec.afternoon ? "下午" : "上午"} {slotRec.time}</b>
                        </span>
                        {(field.value !== slotRec.date || watchedScheduledTime !== slotRec.time) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6 px-2 ml-1.5 text-xs"
                            onClick={() => { field.onChange(slotRec.date); form.setValue("scheduledTime", slotRec.time); }}
                            data-testid="button-apply-recommendation"
                          >
                            套用
                          </Button>
                        )}
                      </div>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="scheduledTime"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>排件時間 <span className="text-destructive">*</span></FormLabel>
                  <FormControl>
                    <Input 
                      type="time"
                      placeholder="例: 09:00" 
                      {...field}
                      onChange={(e) => { scheduleTouched.current = true; field.onChange(e); }}
                      data-testid="input-time"
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">常用時間：09:00（上午）、14:00（下午）</p>
                  {!isLeave && <AssistantNotice surveyorName={watchedSurveyor} date={watchedSurveyDate} time={watchedScheduledTime} />}
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>備註</FormLabel>
                  <FormControl>
                    <Textarea 
                      placeholder="其他備註事項..."
                      className="resize-none"
                      {...field}
                      data-testid="textarea-notes"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {hasValidationWarnings && (
              <Alert variant="destructive" className="border-destructive/50 bg-destructive/10">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription className="space-y-1">
                  {isSurveyorOnLeave && (
                    <p>所選測量員 ({watchedSurveyor}) 在{rangeMulti ? "這段期間有" : "該日期"}請假，請重新選擇</p>
                  )}
                  {isTimeSlotFull && (
                    <p>{rangeMulti ? "該測量員在這段期間已有其他案件" : `該測量員在此時段 (${watchedScheduledTime}) 已有案件`}，請選擇其他時段或測量員</p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {helperIssues.length > 0 && (
              <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="helper-warn">
                <AlertTriangle className="h-4 w-4 !text-amber-600" />
                <AlertDescription className="space-y-1">
                  {helperIssues.map((t) => <p key={t}>{t}</p>)}
                  <p className="text-xs opacity-80">仍可儲存，請確認協辦的人能到場。</p>
                </AlertDescription>
              </Alert>
            )}

            <DialogFooter className="gap-2">
              {/* 延期後的新案件：不提供刪除，改成取消延期、更改延期日期 */}
              {isEditing && editCase?.postponedFromId && !isPostponed(editCase) && (
                <div className="flex gap-2 sm:mr-auto">
                  <Button type="button" variant="outline" className="border-destructive/60 text-destructive hover:bg-destructive/10" disabled={isPending}
                    onClick={() => { if (confirm("取消延期？這件延期後的新案件會刪除，原案件恢復為一般案件。")) { onOpenChange(false); onCancelPostpone?.(editCase); } }}
                    data-testid="button-cancel-postpone">
                    取消延期
                  </Button>
                  <Button type="button" variant="outline" className="border-amber-500 text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950" disabled={isPending}
                    onClick={() => { onOpenChange(false); onChangePostponeDate?.(editCase); }}
                    data-testid="button-change-postpone-date">
                    <CalendarClock className="mr-2 h-4 w-4" />
                    更改延期日期
                  </Button>
                </div>
              )}
              {isEditing && editCase && isPostponed(editCase) && (
                <Button type="button" variant="outline" className="border-destructive/60 text-destructive hover:bg-destructive/10" disabled={isPending}
                  onClick={() => { if (confirm(editCase.postponedToId ? "取消延期？延期後的新案件會刪除，這件恢復為一般案件。" : "取消延期？這件恢復為一般案件。")) { onOpenChange(false); onCancelPostpone?.(editCase); } }}
                  data-testid="button-cancel-postpone-orig">
                  取消延期
                </Button>
              )}
              {isEditing && !(editCase?.postponedFromId && !isPostponed(editCase)) && (
                <Button
                  type="button"
                  variant="destructive"
                  className="sm:mr-auto"
                  onClick={() => setConfirmDeleteOpen(true)}
                  disabled={isPending}
                  data-testid="button-delete-case"
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  刪除案件
                </Button>
              )}
              {isEditing && editCase && onPostpone && (!isPostponed(editCase) || isPostponePending(editCase)) && (
                <Button
                  type="button"
                  variant="outline"
                  className="border-amber-500 text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950"
                  onClick={() => { onOpenChange(false); onPostpone(editCase); }}
                  disabled={isPending}
                  data-testid="button-postpone-case"
                >
                  <CalendarClock className="mr-2 h-4 w-4" />
                  {isPostponePending(editCase) ? "排定延期日期" : "延期"}
                </Button>
              )}
              <Button 
                type="button" 
                variant="outline" 
                onClick={() => onOpenChange(false)}
                data-testid="button-cancel"
              >
                取消
              </Button>
              <Button 
                type="submit" 
                disabled={isPending || hasValidationWarnings}
                data-testid="button-submit"
              >
                {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {isEditing ? "更新案件" : "新增案件"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
        )}
      </DialogContent>

      {workdayAlert}

      <AlertDialog open={!!pastMove} onOpenChange={(o) => { if (!o) setPastMove(null); }}>
        <AlertDialogContent data-testid="past-move-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>這件案件的日期已經過了，要改用「延期」嗎？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  原本排在 <b>{editCase && fmtDate(editCase.surveyDate)}</b>，你改成 <b>{pastMove && fmtDate(pastMove.surveyDate)}</b>。
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li><b>延期</b>（建議）：{editCase && fmtDate(editCase.surveyDate)} 留下延期紀錄，{pastMove && fmtDate(pastMove.surveyDate)} 另建一件新案件；報表、測量案件排程都對得上。</li>
                  <li><b>仍要更改</b>：直接把這件搬到新日期，原日期不會留下紀錄（只適合當初日期登記錯誤）。</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <AlertDialogCancel data-testid="button-past-move-cancel">返回修改</AlertDialogCancel>
            <Button
              type="button"
              variant="outline"
              onClick={() => { pastMoveOk.current = true; setPastMove(null); form.handleSubmit(onSubmit)(); }}
              data-testid="button-past-move-force"
            >
              仍要更改
            </Button>
            <AlertDialogAction
              onClick={() => { const d = pastMove!; setPastMove(null); onOpenChange(false); onPostpone?.(editCase!, { date: d.surveyDate, time: d.scheduledTime }); }}
              className="bg-amber-600 hover:bg-amber-700 text-white"
              data-testid="button-past-move-postpone"
            >
              改用延期
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!stale} onOpenChange={(o) => { if (!o) setStale(null); }}>
        <AlertDialogContent data-testid="stale-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>這件案件剛被其他人修改過</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>你開啟之後，有人先存了新的內容。要怎麼處理？</p>
                {stale && (
                  <div className="rounded border bg-muted p-2 text-xs space-y-0.5">
                    <div>對方存的：{fmtDate(stale.surveyDate)} {stale.scheduledTime}・{stale.surveyor}</div>
                    <div>{stale.caseType}・{stale.landParcel}{stale.owner ? `・${stale.owner}` : ""}</div>
                    {stale.notes && <div>備註：{stale.notes}</div>}
                  </div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => { queryClient.invalidateQueries({ queryKey: ["/api/cases"] }); setStale(null); onOpenChange(false); }}
              data-testid="button-stale-discard"
            >
              放棄我的修改
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { overwrite.current = true; setStale(null); form.handleSubmit(onSubmit)(); }}
              className="bg-amber-600 hover:bg-amber-700 text-white"
              data-testid="button-stale-overwrite"
            >
              仍以我的內容儲存
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>確認刪除</AlertDialogTitle>
            <AlertDialogDescription>
              確定要刪除案件「{editCase ? caseLabel(editCase) : ""}」嗎？此操作無法復原。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-delete-case-cancel">取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                deleteMutation.mutate();
              }}
              disabled={deleteMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-delete-case-confirm"
            >
              {deleteMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "刪除"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
