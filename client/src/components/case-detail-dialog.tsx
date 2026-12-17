import { format } from "date-fns";
import { fmtCaseDate, fmtDate } from "@/lib/date-style";
import { zhTW } from "date-fns/locale";
import { MapPin, Calendar, Clock, User, FileText, CheckCircle, XCircle, Loader2, Edit, CalendarClock, ArrowRight, ArrowLeft, RefreshCw } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useMutation } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { isPostponed, isPostponePending, subsOf, helpersOf, type SurveyCase } from "@shared/schema";
import { caseLabel, applicantText } from "@/lib/receive";

interface CaseDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caseData: SurveyCase | null;
  onEdit?: (caseData: SurveyCase) => void;
  onPostpone?: (caseData: SurveyCase) => void;
  onOpenCase?: (id: string) => void;
  onChangePostponeDate?: (caseData: SurveyCase) => void;
  onCancelPostpone?: (caseData: SurveyCase) => void;
}

export function CaseDetailDialog({ open, onOpenChange, caseData, onEdit, onPostpone, onOpenCase, onChangePostponeDate, onCancelPostpone }: CaseDetailDialogProps) {
  const cancelMutation = { isPending: false, mutate: (_id: string) => { if (caseData && confirm("取消延期？延期後的新案件會刪除，原案件恢復為一般案件。")) { onOpenChange(false); onCancelPostpone?.(caseData); } } };
  if (!caseData) return null;
  const postponed = isPostponed(caseData), pending = isPostponePending(caseData);

  const getCoordinateStatusBadge = () => {
    switch (caseData.coordinateStatus) {
      case "success":
        return (
          <Badge variant="default" className="bg-green-600">
            <CheckCircle className="h-3 w-3 mr-1" />
            座標已取得
          </Badge>
        );
      case "failed":
        return (
          <Badge variant="destructive">
            <XCircle className="h-3 w-3 mr-1" />
            座標取得失敗
          </Badge>
        );
      case "processing":
        return (
          <Badge variant="secondary">
            <Loader2 className="h-3 w-3 mr-1 animate-spin" />
            座標查詢中
          </Badge>
        );
      default:
        return (
          <Badge variant="outline">
            <Clock className="h-3 w-3 mr-1" />
            等待查詢
          </Badge>
        );
    }
  };

  // 多日作業：顯示第一天到最後一天
  const formattedDate = caseData.surveyDate
    ? caseData.endDate && caseData.endDate > caseData.surveyDate
      ? `${fmtCaseDate(caseData, { weekday: true })}（多日作業）`
      : fmtDate(caseData.surveyDate, { long: true, weekday: true })
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <DialogTitle className="text-xl">{caseLabel(caseData)}</DialogTitle>
              {(caseData.receiveDate || caseData.receiveWord) && (
                <p className="text-sm text-muted-foreground mt-1" data-testid="text-receive-info">
                  收件 {[fmtDate(caseData.receiveDate, { long: true }), caseData.receiveWord].filter(Boolean).join("・")}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
            {onPostpone && (!postponed || pending) && (
              <Button
                variant="outline"
                size="sm"
                className="border-amber-500 text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950"
                onClick={() => {
                  onOpenChange(false);
                  onPostpone(caseData);
                }}
                data-testid="button-postpone-case"
              >
                <CalendarClock className="h-4 w-4 mr-1" />
                {pending ? "排定延期日期" : "延期"}
              </Button>
            )}
            {onEdit && (
              <Button 
                variant="outline" 
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onEdit(caseData);
                }}
                data-testid="button-edit-case"
              >
                <Edit className="h-4 w-4 mr-1" />
                編輯
              </Button>
            )}
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="secondary">{caseData.caseType}</Badge>
            {postponed && (
              <Badge className="bg-amber-500 hover:bg-amber-500 text-white" data-testid="badge-postponed">
                {pending ? "延期・未排日期" : "延期"}
              </Badge>
            )}
            {getCoordinateStatusBadge()}
            {caseData.coordinateStatus !== "success" && caseData.coordinateStatus !== "processing" && <RefreshCoordsButton id={caseData.id} />}
          </div>

          {(postponed || caseData.postponedFromId) && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-3 text-sm space-y-1.5" data-testid="postpone-info">
              {postponed && <div><span className="font-medium">延期理由：</span>{caseData.postponeReason || "（未填）"}</div>}
              {caseData.postponedToId && (
                <button type="button" className="flex items-center gap-1 text-amber-700 dark:text-amber-400 hover:underline" onClick={() => onOpenCase?.(caseData.postponedToId!)}>
                  已延期至 {fmtDate(caseData.postponedToDate)} {caseData.postponedToTime}<ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
              {pending && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-amber-700 dark:text-amber-400">尚未排定延期日期</span>
                  <Button variant="ghost" size="sm" className="h-7" onClick={() => cancelMutation.mutate(caseData.id)} disabled={cancelMutation.isPending} data-testid="button-cancel-postpone">
                    取消延期
                  </Button>
                </div>
              )}
              {caseData.postponedFromId && (
                <button type="button" className="flex items-center gap-1 text-amber-700 dark:text-amber-400 hover:underline" onClick={() => onOpenCase?.(caseData.postponedFromId!)}>
                  <ArrowLeft className="h-3.5 w-3.5" />由 {fmtDate(caseData.postponedFromDate)} {caseData.postponedFromTime} 延期而來
                </button>
              )}
              {(caseData.postponedToId || (caseData.postponedFromId && !postponed)) && (
                <div className="flex gap-2 pt-1">
                  {caseData.postponedFromId && !postponed && (
                    <Button variant="outline" size="sm" className="h-7" onClick={() => { onOpenChange(false); onChangePostponeDate?.(caseData); }} data-testid="button-detail-change-pp-date">更改延期日期</Button>
                  )}
                  <Button variant="ghost" size="sm" className="h-7 text-destructive" onClick={() => cancelMutation.mutate(caseData.id)} data-testid="button-detail-cancel-pp">取消延期</Button>
                </div>
              )}
            </div>
          )}

          <Separator />

          <div className="grid gap-4">
            <div className="flex items-start gap-3">
              <MapPin className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium">地段地號</p>
                <p className="text-sm text-muted-foreground">{caseData.landParcel}</p>
                {subsOf(caseData).length > 0 && (
                  <div className="mt-1.5 text-sm" data-testid="detail-subs">
                    <p className="font-medium">連件 {subsOf(caseData).length} 件</p>
                    {subsOf(caseData).map((x, i) => (
                      <p key={i} className="text-muted-foreground">{[x.caseNumber && `案號 ${x.caseNumber}`, x.caseType, x.landParcel].filter(Boolean).join("・")}</p>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {applicantText(caseData) && (
              <div className="flex items-start gap-3">
                <User className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium">申請人</p>
                  <p className="text-sm text-muted-foreground" data-testid="text-applicant">{applicantText(caseData)}</p>
                </div>
              </div>
            )}

            {caseData.agent && (
              <div className="flex items-start gap-3">
                <User className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium">代理人</p>
                  <p className="text-sm text-muted-foreground" data-testid="text-agent">{caseData.agent}</p>
                </div>
              </div>
            )}

            <div className="flex items-start gap-3">
              <Calendar className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium">預定日期</p>
                <p className="text-sm text-muted-foreground">{formattedDate}</p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <Clock className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium">排件時間</p>
                <p className="text-sm text-muted-foreground">{caseData.scheduledTime}</p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <User className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium">測量員</p>
                <p className="text-sm text-muted-foreground">{caseData.surveyor}{helpersOf(caseData).length > 0 && "（主辦）"}</p>
                {helpersOf(caseData).length > 0 && <p className="text-sm text-muted-foreground" data-testid="detail-helpers">協辦：{helpersOf(caseData).join("、")}</p>}
              </div>
            </div>

            {(caseData.longitude && caseData.latitude) && (
              <div className="flex items-start gap-3">
                <MapPin className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium">座標（經緯度 WGS84）</p>
                  <p className="text-sm text-muted-foreground font-mono">
                    {caseData.latitude?.toFixed(6)}, {caseData.longitude?.toFixed(6)}
                  </p>
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${caseData.latitude},${caseData.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-primary hover:underline"
                    data-testid="link-google-maps"
                  >
                    在 Google 地圖開啟
                  </a>
                  {caseData.coordinateSource && (
                    <p className="text-xs text-muted-foreground">
                      來源: {caseData.coordinateSource === "nlsc" ? "NLSC 國土測繪中心" : "苗栗縣 GIS"}
                    </p>
                  )}
                </div>
              </div>
            )}

            {caseData.notes && (
              <div className="flex items-start gap-3">
                <FileText className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-medium">備註</p>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">{caseData.notes}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// 座標沒取得時重新查詢（原本只在列表裡有這顆按鈕）
function RefreshCoordsButton({ id }: { id: string }) {
  const { toast } = useToast();
  const m = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/cases/${id}/refresh-coordinates`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/cases"] });
      toast({ title: "座標查詢中", description: "系統正在重新查詢座標資訊" });
    },
    onError: (error: Error) => toast({ title: "查詢失敗", description: error.message, variant: "destructive" }),
  });
  return (
    <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => m.mutate()} disabled={m.isPending} data-testid="button-detail-refresh-coords">
      <RefreshCw className={`h-3 w-3 mr-1 ${m.isPending ? "animate-spin" : ""}`} />
      重新查座標
    </Button>
  );
}
