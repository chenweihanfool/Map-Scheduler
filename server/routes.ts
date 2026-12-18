import crypto from "crypto";
import { normalizeTime } from "./schema-upgrade";
import { z } from "zod";
import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { mergeAfterSave } from "./leave-merge";
import { TW_HOLIDAYS, TW_MAKEUP, holidayYears } from "@shared/holidays";
import { BUILTIN_LAND_SECTIONS, LAND_SECTIONS, applyCustomSections } from "@shared/land-sections";

// 段資料管理：把資料庫的手動地段合併進共用清單（啟動時與每次修改後）
// 地段名稱出現在地號裡、還沒有座標的案件，在背景重新查座標（段資料管理新增段之後、以及啟動時）
export async function relookupSections(names: string[]): Promise<number> {
  const list = names.filter(Boolean);
  if (!list.length) return 0;
  const retry = (await storage.getAllCases()).filter((c) =>
    c.coordinateStatus !== "success" && c.coordinateStatus !== "processing" && list.some((n) => (c.landParcel || "").includes(n)));
  (async () => {
    for (const c of retry) await processCoordinateLookup(c.id).catch((err) => console.error("重新查座標失敗：", err));
  })();
  if (retry.length) console.log(`[段資料] ${list.join("、")}：${retry.length} 件案件重新查座標`);
  return retry.length;
}
export async function relookupCustomSections(): Promise<void> {
  try {
    const rows = await storage.getLandSections();
    await relookupSections(rows.filter((r) => !r.retired).map((r) => r.name));
  } catch (error) { console.error("段資料重新查座標失敗：", error); }
}
export async function reloadLandSections(): Promise<void> {
  try { applyCustomSections(await storage.getLandSections()); }
  catch (error) { console.error("讀取段資料失敗：", error); }
}
import {
  insertSurveyCaseSchema,
  updateSurveyCaseSchema,
  insertSurveyorSchema,
  updateSurveyorSchema,
  updateSettingsSchema,
  insertSurveyorLeaveSchema,
  insertCaseTypeSchema,
  CASE_TYPES,
  leaveTypeField,
  landSectionSchema,
  type CoordinateStatus,
  type SurveyCase,
  insertAssistantSchema, updateAssistantSchema, insertAssistantLeaveSchema,
  insertAgentSchema,
  updateAgentSchema,
  postponeSchema,
  isPostponed,
  involves,
  helpersOf,
  workdayOverrideSchema,
  fixEndDate,
  lastDateOf,
  isMultiDay,
} from "@shared/schema";
import { processCoordinateLookup, lookupCoordinates } from "./coordinate-service";

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Health check; deployMarker 用來確認自動部署已更新到最新版本
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, deployMarker: "2026-10-12-deploy-test" });
  });

  // Get all survey cases
  app.get("/api/cases", async (req, res) => {
    try {
      const cases = await storage.getAllCases();
      res.json(cases);
    } catch (error) {
      console.error("Error fetching cases:", error);
      res.status(500).json({ error: "Failed to fetch cases" });
    }
  });

  // Search survey cases
  app.get("/api/cases/search", async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query || query.trim().length === 0) {
        return res.json([]);
      }
      const cases = await storage.searchCases(query.trim());
      res.json(cases);
    } catch (error) {
      console.error("Error searching cases:", error);
      res.status(500).json({ error: "Failed to search cases" });
    }
  });

  // Smart surveyor recommendation based on land parcel history
  app.get("/api/cases/recommend-surveyor", async (req, res) => {
    try {
      const section = req.query.section as string;
      const lotNumber = req.query.lotNumber as string;
      
      if (!section || !lotNumber) {
        return res.json({ recommendations: [] });
      }

      const allCases = await storage.getAllCases();
      
      const extractSection = (landParcel: string): string => {
        const match = landParcel.match(/^(.+段)/);
        return match ? match[1] : landParcel;
      };

      const extractLotNumbers = (landParcel: string): number[] => {
        const sectionMatch = landParcel.match(/^.+段(.*)$/);
        if (!sectionMatch) return [];
        const lotPart = sectionMatch[1];
        const numbers: number[] = [];
        const matches = lotPart.match(/\d+/g);
        if (matches) {
          matches.forEach(m => numbers.push(parseInt(m)));
        }
        return numbers;
      };

      const inputLotNumbers: number[] = [];
      const lotMatches = lotNumber.match(/\d+/g);
      if (lotMatches) {
        lotMatches.forEach(m => inputLotNumbers.push(parseInt(m)));
      }

      if (inputLotNumbers.length === 0) {
        return res.json({ recommendations: [] });
      }

      const surveyorScores: Record<string, { score: number; reasons: string[] }> = {};

      for (const c of allCases) {
        const caseSection = extractSection(c.landParcel);
        
        if (caseSection === section) {
          const caseLotNumbers = extractLotNumbers(c.landParcel);
          if (caseLotNumbers.length === 0) continue;

          let exactMatch = false;
          let nearbyMatch = false;
          
          for (const inputLot of inputLotNumbers) {
            for (const caseLot of caseLotNumbers) {
              if (inputLot === caseLot) {
                exactMatch = true;
              } else if (Math.abs(inputLot - caseLot) <= 10) {
                nearbyMatch = true;
              }
            }
          }

          if (!exactMatch && !nearbyMatch) continue;

          if (!surveyorScores[c.surveyor]) {
            surveyorScores[c.surveyor] = { score: 0, reasons: [] };
          }

          if (exactMatch) {
            surveyorScores[c.surveyor].score += 10;
            const lotStr = caseLotNumbers.join('、');
            const reason = `曾辦理相同地號 ${caseSection}${lotStr}`;
            if (!surveyorScores[c.surveyor].reasons.includes(reason)) {
              surveyorScores[c.surveyor].reasons.push(reason);
            }
          } else {
            surveyorScores[c.surveyor].score += 5;
            const lotStr = caseLotNumbers.join('、');
            const reason = `曾辦理鄰近地號(±10) ${caseSection}${lotStr}`;
            if (!surveyorScores[c.surveyor].reasons.includes(reason)) {
              surveyorScores[c.surveyor].reasons.push(reason);
            }
          }
        }
      }

      // 課長不參與排件，不列入推薦
      const excluded = new Set((await storage.getAllSurveyors()).filter(s => s.businessAttribute === "課長").map(s => s.name));
      const recommendations = Object.entries(surveyorScores)
        .filter(([surveyor]) => !excluded.has(surveyor))
        .map(([surveyor, data]) => ({
          surveyor,
          score: data.score,
          reasons: data.reasons,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      res.json({ recommendations });
    } catch (error) {
      console.error("Error getting surveyor recommendation:", error);
      res.status(500).json({ error: "Failed to get recommendation" });
    }
  });

  // Get single survey case
  app.get("/api/cases/:id", async (req, res) => {
    try {
      const surveyCase = await storage.getCase(req.params.id);
      if (!surveyCase) {
        return res.status(404).json({ error: "Case not found" });
      }
      res.json(surveyCase);
    } catch (error) {
      console.error("Error fetching case:", error);
      res.status(500).json({ error: "Failed to fetch case" });
    }
  });

  // Create new survey case
  // 延期（body：reason、date 可留空、time）；沒給日期時只標延期，之後再呼叫一次即可排新日期
  // 避免兩人同時編輯互相覆蓋：前端帶上開啟時的 updatedAt，若這段期間被別人改過回傳目前內容（呼叫端回 409）
  const staleCheck = async (id: string, body: any): Promise<SurveyCase | null> => {
    const expected = body?.expectedUpdatedAt;
    if (body && "expectedUpdatedAt" in body) delete body.expectedUpdatedAt;
    if (!expected) return null;
    const current = await storage.getCase(id);
    return current?.updatedAt && new Date(current.updatedAt).getTime() !== new Date(expected).getTime() ? current : null;
  };

  app.post("/api/cases/:id/postpone", async (req, res) => {
    try {
      const stale = await staleCheck(req.params.id, req.body);
      if (stale) return res.status(409).json({ error: "STALE", message: "這件案件在你編輯期間已被修改", current: stale });
      const parsed = postponeSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      const { reason, date, time } = parsed.data;
      res.json(await storage.postponeCase(req.params.id, reason, date || undefined, time || undefined));
    } catch (error: any) {
      if (error?.status) return res.status(error.status).json({ error: error.message });
      console.error("Error postponing case:", error);
      res.status(500).json({ error: "Failed to postpone case" });
    }
  });

  app.post("/api/cases/:id/postpone/cancel", async (req, res) => {
    try {
      const c = await storage.cancelPostpone(req.params.id);
      if (!c) return res.status(404).json({ error: "Case not found" });
      res.json(c);
    } catch (error: any) {
      if (error?.status) return res.status(error.status).json({ error: error.message });
      console.error("Error cancelling postpone:", error);
      res.status(500).json({ error: "Failed to cancel postpone" });
    }
  });

  app.post("/api/cases", async (req, res) => {
    try {
      const validationResult = insertSurveyCaseSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }

      fixEndDate(null, validationResult.data);   // 多日作業：最後一天不晚於第一天就當單日
      // 協辦：去掉重複與主辦本人，沒有就存空白
      if (validationResult.data.helpers) { const h = helpersOf(validationResult.data); validationResult.data.helpers = h.length ? h : null; }
      // Try to get coordinates, but allow case creation even without coordinates
      const landParcel = validationResult.data.landParcel;
      const coordinates = await lookupCoordinates(landParcel);
      
      // Add coordinates to the case data before saving (null if not found)
      const caseDataWithCoords = {
        ...validationResult.data,
        scheduledTime: normalizeTime(validationResult.data.scheduledTime) ?? validationResult.data.scheduledTime,   // 一律存 HH:MM
        longitude: coordinates?.longitude ?? null,
        latitude: coordinates?.latitude ?? null,
      };

      const surveyCase = await storage.createCase(caseDataWithCoords);
      
      // Update coordinate status based on lookup result
      const coordinateStatus: CoordinateStatus = coordinates ? "success" : "not_found";
      const coordinateSource = coordinates?.source ?? null;
      
      await storage.updateCaseCoordinates(
        surveyCase.id,
        coordinates?.longitude ?? null,
        coordinates?.latitude ?? null,
        coordinateStatus,
        coordinateSource ?? undefined
      );

      res.status(201).json({
        ...surveyCase,
        longitude: coordinates?.longitude ?? null,
        latitude: coordinates?.latitude ?? null,
        coordinateStatus,
        coordinateSource,
        coordinateWarning: coordinates ? undefined : `無法取得座標，案件已儲存但無法在地圖上顯示`,
      });
    } catch (error) {
      console.error("Error creating case:", error);
      res.status(500).json({ error: "Failed to create case" });
    }
  });

  // Update survey case
  app.patch("/api/cases/:id", async (req, res) => {
    try {
      const stale = await staleCheck(req.params.id, req.body);
      if (stale) return res.status(409).json({ error: "STALE", message: "這件案件在你編輯期間已被修改", current: stale });
      const validationResult = updateSurveyCaseSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }

      if (validationResult.data.scheduledTime) validationResult.data.scheduledTime = normalizeTime(validationResult.data.scheduledTime) ?? validationResult.data.scheduledTime;
      // 多日作業：只改第一天（拖曳改期、改日期）時最後一天跟著平移，天數不變
      if (validationResult.data.surveyDate || validationResult.data.endDate !== undefined) fixEndDate(await storage.getCase(req.params.id), validationResult.data);
      // 協辦：改了協辦或主辦時，去掉重複與主辦本人（主辦換成原本的協辦時，自動從協辦移除）
      if (validationResult.data.helpers !== undefined || validationResult.data.surveyor) {
        const cur = await storage.getCase(req.params.id);
        // 拖到協辦那一列（只改主辦、沒帶協辦）：兩人對調，原主辦改當協辦，不會從案件消失
        if (validationResult.data.helpers === undefined && cur && validationResult.data.surveyor && validationResult.data.surveyor !== cur.surveyor && helpersOf(cur).includes(validationResult.data.surveyor)) {
          validationResult.data.helpers = [...helpersOf(cur), cur.surveyor];
        }
        const h = helpersOf({ surveyor: validationResult.data.surveyor ?? cur?.surveyor ?? "", helpers: validationResult.data.helpers !== undefined ? validationResult.data.helpers : cur?.helpers });
        validationResult.data.helpers = h.length ? h : null;
      }
      const surveyCase = await storage.updateCase(req.params.id, validationResult.data);
      if (!surveyCase) {
        return res.status(404).json({ error: "Case not found" });
      }

      // 延期前後的案件互相連動（共用欄位、彼此記錄的日期時間）
      const linked = await storage.syncPostponeChain(surveyCase.id);

      // If land parcel changed, re-trigger coordinate lookup
      if (validationResult.data.landParcel) {
        for (const id of [surveyCase.id, ...linked.map((c) => c.id)]) {
          processCoordinateLookup(id).catch(err => {
            console.error("Background coordinate lookup failed:", err);
          });
        }
      }

      res.json(surveyCase);
    } catch (error) {
      console.error("Error updating case:", error);
      res.status(500).json({ error: "Failed to update case" });
    }
  });

  // Delete survey case
  app.delete("/api/cases/:id", async (req, res) => {
    try {
      const row = await storage.getCase(req.params.id);   // 回傳刪除前的內容，前端可「復原」
      const deleted = await storage.deleteCase(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Case not found" });
      }
      res.json({ deleted: row });
    } catch (error) {
      console.error("Error deleting case:", error);
      res.status(500).json({ error: "Failed to delete case" });
    }
  });

  // 復原刪除的案件（用刪除時回傳的完整內容，保留原本的 id 與延期連結）
  app.post("/api/cases/restore", async (req, res) => {
    try {
      const row = req.body?.case;
      if (!row?.id || !row.surveyDate || !row.surveyor) return res.status(400).json({ error: "資料不完整" });
      res.json(await storage.restoreCase(row));
    } catch (error: any) {
      console.error("Error restoring case:", error);
      res.status(error?.status || 500).json({ error: error?.message || "Failed to restore case" });
    }
  });

  // Refresh coordinates for a case
  /* 依「段＋地號」查座標（給測量案件排程手動新增、沒有連到 Map-Scheduler 的案件用）。
     先找本系統已有座標的同地號案件，再查國土測繪中心；結果暫存在記憶體，避免重複查詢 */
  const geoCache = new Map<string, { latitude: number; longitude: number; source: string }>();
  let geoBusy = 0;
  app.get("/api/geocode", async (req, res) => {
    const parcel = String(req.query.parcel ?? "").replace(/\s+/g, "").replace(/地號$/, "");
    if (!parcel || parcel.length > 80 || !/段.*\d/.test(parcel)) return res.status(400).json({ error: "請提供「段名＋地號」，例 苑裡鎮田寮段123-4" });
    if (geoCache.has(parcel)) {
      return res.json(geoCache.get(parcel));
    }
    try {
      const cases = await storage.getAllCases();
      const same = cases.find((c) => c.latitude != null && c.longitude != null && c.landParcel.replace(/\s+/g, "").replace(/地號$/, "") === parcel);
      if (same) {
        const r = { latitude: Number(same.latitude), longitude: Number(same.longitude), source: same.coordinateSource || "case" };
        geoCache.set(parcel, r);
        return res.json(r);
      }
      if (geoBusy >= 3) return res.status(429).json({ error: "查詢中的地號太多，請稍後再試" });
      geoBusy++;
      try {
        const r = await lookupCoordinates(parcel);
        const out = r ? { latitude: r.latitude, longitude: r.longitude, source: r.source } : null;
        if (geoCache.size > 3000) geoCache.clear();
        if (out) geoCache.set(parcel, out);   // 查不到可能只是對方逾時，不記下來，下次再查
        return out ? res.json(out) : res.status(404).json({ error: "查無座標" });
      } finally { geoBusy--; }
    } catch (error) {
      console.error("查座標失敗：", error);
      res.status(500).json({ error: "查座標失敗" });
    }
  });

  app.post("/api/cases/:id/refresh-coordinates", async (req, res) => {
    try {
      const surveyCase = await storage.getCase(req.params.id);
      if (!surveyCase) {
        return res.status(404).json({ error: "Case not found" });
      }

      // Trigger async coordinate lookup
      processCoordinateLookup(req.params.id).catch(err => {
        console.error("Background coordinate lookup failed:", err);
      });

      res.json({ message: "Coordinate refresh initiated" });
    } catch (error) {
      console.error("Error refreshing coordinates:", error);
      res.status(500).json({ error: "Failed to refresh coordinates" });
    }
  });

  // ===== Surveyors API =====
  
  app.get("/api/surveyors", async (req, res) => {
    try {
      const surveyorsList = await storage.getAllSurveyors();
      res.json(surveyorsList);
    } catch (error) {
      console.error("Error fetching surveyors:", error);
      res.status(500).json({ error: "Failed to fetch surveyors" });
    }
  });

  // 拖動排序：依傳入的 id 順序重設 sortOrder（順序模式的排件順序也跟著這個順序）
  const orderSchema = z.object({ ids: z.array(z.string()).min(1) });

  app.put("/api/surveyors/order", async (req, res) => {
    try {
      const parsed = orderSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
      await storage.reorderSurveyors(parsed.data.ids);
      res.json(await storage.getAllSurveyors());
    } catch (error) {
      console.error("Error reordering surveyors:", error);
      res.status(500).json({ error: "Failed to reorder surveyors" });
    }
  });

  app.get("/api/surveyors/:id", async (req, res) => {
    try {
      const surveyor = await storage.getSurveyor(req.params.id);
      if (!surveyor) {
        return res.status(404).json({ error: "Surveyor not found" });
      }
      res.json(surveyor);
    } catch (error) {
      console.error("Error fetching surveyor:", error);
      res.status(500).json({ error: "Failed to fetch surveyor" });
    }
  });

  app.post("/api/surveyors", async (req, res) => {
    try {
      const validationResult = insertSurveyorSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }
      const surveyor = await storage.createSurveyor(validationResult.data);
      res.status(201).json(surveyor);
    } catch (error) {
      console.error("Error creating surveyor:", error);
      res.status(500).json({ error: "Failed to create surveyor" });
    }
  });

  app.patch("/api/surveyors/:id", async (req, res) => {
    try {
      const validationResult = updateSurveyorSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }
      const surveyor = await storage.updateSurveyor(req.params.id, validationResult.data);
      if (!surveyor) {
        return res.status(404).json({ error: "Surveyor not found" });
      }
      res.json(surveyor);
    } catch (error) {
      console.error("Error updating surveyor:", error);
      res.status(500).json({ error: "Failed to update surveyor" });
    }
  });

  app.delete("/api/surveyors/:id", async (req, res) => {
    try {
      const deleted = await storage.deleteSurveyor(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Surveyor not found" });
      }
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting surveyor:", error);
      res.status(500).json({ error: "Failed to delete surveyor" });
    }
  });

  // Get next suggested surveyor based on assignment mode
  // Accepts optional ?date=YYYY-MM-DD to exclude surveyors on leave
  app.get("/api/surveyors/next/suggested", async (req, res) => {
    try {
      const settings = await storage.getSettings();
      const allSurveyors = await storage.getAllSurveyors();
      const date = req.query.date as string | undefined;
      
      // Get surveyors on leave for the given date
      let surveyorIdsOnLeave: Set<string> = new Set();
      if (date) {
        const leaves = await storage.getLeavesByDate(date);
        surveyorIdsOnLeave = new Set(leaves.map(l => l.surveyorId));
      }
      
      // Filter only 複丈組 surveyors for auto-assignment, excluding those on leave
      const eligibleSurveyors = allSurveyors
        .filter(s => s.businessAttribute === "複丈組" && !surveyorIdsOnLeave.has(s.id))
        .sort((a, b) => a.sortOrder - b.sortOrder);
      
      if (eligibleSurveyors.length === 0) {
        return res.json({ surveyor: null, mode: settings.assignmentMode });
      }

      let suggestedSurveyor;
      
      if (settings.assignmentMode === "sequential") {
        // Sequential mode: find next surveyor in order after lastAssignedSurveyorId
        const lastId = settings.lastAssignedSurveyorId;
        if (!lastId) {
          // No previous assignment, start with first surveyor
          suggestedSurveyor = eligibleSurveyors[0];
        } else {
          // Find the index of the last assigned surveyor
          const lastIndex = eligibleSurveyors.findIndex(s => s.id === lastId);
          if (lastIndex === -1) {
            // Last assigned surveyor not found in eligible list (maybe deleted, on leave, or changed attribute)
            suggestedSurveyor = eligibleSurveyors[0];
          } else {
            // Rotate to the next surveyor in the list
            const nextIndex = (lastIndex + 1) % eligibleSurveyors.length;
            suggestedSurveyor = eligibleSurveyors[nextIndex];
          }
        }
      } else {
        // Points mode: find surveyor with lowest points
        suggestedSurveyor = eligibleSurveyors.reduce((min, s) => 
          s.points < min.points ? s : min
        , eligibleSurveyors[0]);
      }

      res.json({ surveyor: suggestedSurveyor, mode: settings.assignmentMode });
    } catch (error) {
      console.error("Error getting suggested surveyor:", error);
      res.status(500).json({ error: "Failed to get suggested surveyor" });
    }
  });

  // ===== Settings API =====
  
  app.get("/api/settings", async (req, res) => {
    try {
      const settings = await storage.getSettings();
      res.json(settings);
    } catch (error) {
      console.error("Error fetching settings:", error);
      res.status(500).json({ error: "Failed to fetch settings" });
    }
  });

  app.patch("/api/settings", async (req, res) => {
    try {
      const validationResult = updateSettingsSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }
      const settings = await storage.updateSettings(validationResult.data);
      res.json(settings);
    } catch (error) {
      console.error("Error updating settings:", error);
      res.status(500).json({ error: "Failed to update settings" });
    }
  });

  // Add points to surveyor after case assignment
  app.post("/api/surveyors/:id/add-points", async (req, res) => {
    try {
      const { points } = req.body;
      if (typeof points !== "number") {
        return res.status(400).json({ error: "Points must be a number" });
      }
      const surveyor = await storage.addPointsToSurveyor(req.params.id, points);
      if (!surveyor) {
        return res.status(404).json({ error: "Surveyor not found" });
      }
      res.json(surveyor);
    } catch (error) {
      console.error("Error adding points:", error);
      res.status(500).json({ error: "Failed to add points" });
    }
  });

  // ===== Surveyor Leaves API =====

  // Find cases scheduled for this surveyor inside the leave range
  const findLeaveConflicts = async (surveyorName: string, startDatetime: string, endDatetime: string) => {
    const allCases = await storage.getAllCases();
    return allCases.filter(c => {
      if (!involves(c, surveyorName) || isPostponed(c)) return false;   // 延期的原案件不算衝突；協辦的案件也算
      const caseDateTime = `${c.surveyDate} ${c.scheduledTime}`;
      // 多日作業：第一天的排件時間到最後一天下班前，和請假期間有重疊就算
      const caseEnd = isMultiDay(c) ? `${lastDateOf(c)} 17:00` : caseDateTime;
      return caseDateTime <= endDatetime && caseEnd >= startDatetime;
    });
  };

  const conflictResponse = (conflicts: SurveyCase[]) => ({
    error: "CONFLICT",
    message: `請假期間已有 ${conflicts.length} 筆排定案件`,
    conflicts: conflicts.map(c => ({
      id: c.id,
      caseNumber: c.caseNumber,
      surveyDate: c.surveyDate,
      scheduledTime: c.scheduledTime,
      landParcel: c.landParcel,
    })),
  });

  // Get upcoming leaves (?includePast=true also returns leaves that already ended)
  app.get("/api/leaves", async (req, res) => {
    try {
      const leaves = await storage.getAllLeaves(req.query.includePast === "true");
      res.json(leaves);
    } catch (error) {
      console.error("Error fetching leaves:", error);
      res.status(500).json({ error: "Failed to fetch leaves" });
    }
  });

  // Get leaves by date
  app.get("/api/leaves/date/:date", async (req, res) => {
    try {
      const leaves = await storage.getLeavesByDate(req.params.date);
      res.json(leaves);
    } catch (error) {
      console.error("Error fetching leaves by date:", error);
      res.status(500).json({ error: "Failed to fetch leaves" });
    }
  });

  // Create leave (with conflict detection)
  app.post("/api/leaves", async (req, res) => {
    try {
      const force = req.query.force === "true";
      const validationResult = insertSurveyorLeaveSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ 
          error: "Validation failed", 
          details: validationResult.error.flatten() 
        });
      }

      const { surveyorName, startDatetime, endDatetime } = validationResult.data;

      // Validate start < end
      if (startDatetime >= endDatetime) {
        return res.status(400).json({ error: "開始時間必須早於結束時間" });
      }

      if (!force) {
        const conflicts = await findLeaveConflicts(surveyorName, startDatetime, endDatetime);
        if (conflicts.length > 0) {
          return res.status(409).json(conflictResponse(conflicts));
        }
      }

      const created = await storage.createLeave(validationResult.data);
      const keptId = await mergeAfterSave(created.id);
      res.status(201).json(keptId === created.id ? (await storage.getLeave(created.id)) ?? created : { ...((await storage.getLeave(keptId)) ?? created), merged: true });
    } catch (error) {
      console.error("Error creating leave:", error);
      res.status(500).json({ error: "Failed to create leave" });
    }
  });

  // Update leave (with conflict detection)
  app.patch("/api/leaves/:id", async (req, res) => {
    try {
      const force = req.query.force === "true";
      const validationResult = insertSurveyorLeaveSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({
          error: "Validation failed",
          details: validationResult.error.flatten()
        });
      }

      const existing = await storage.getLeave(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Leave not found" });
      }

      const { surveyorName, startDatetime, endDatetime } = validationResult.data;
      if (startDatetime >= endDatetime) {
        return res.status(400).json({ error: "開始時間必須早於結束時間" });
      }

      if (!force) {
        const conflicts = await findLeaveConflicts(surveyorName, startDatetime, endDatetime);
        if (conflicts.length > 0) {
          return res.status(409).json(conflictResponse(conflicts));
        }
      }

      const leave = await storage.updateLeave(req.params.id, validationResult.data);
      const keptId = await mergeAfterSave(req.params.id);
      res.json(keptId === req.params.id ? (await storage.getLeave(keptId)) ?? leave : { ...((await storage.getLeave(keptId)) ?? leave), merged: true });
    } catch (error) {
      console.error("Error updating leave:", error);
      res.status(500).json({ error: "Failed to update leave" });
    }
  });

  // Delete leave
  app.delete("/api/leaves/:id", async (req, res) => {
    try {
      const row = await storage.getLeave(req.params.id);
      const deleted = await storage.deleteLeave(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Leave not found" });
      }
      res.json({ success: true, deleted: row });
    } catch (error) {
      console.error("Error deleting leave:", error);
      res.status(500).json({ error: "Failed to delete leave" });
    }
  });

  // ===== 助理與助理請假（不影響排件，只給排件參考）=====
  app.get("/api/assistants", async (_req, res) => {
    try { res.json(await storage.getAssistants()); }
    catch (error) { console.error("Error fetching assistants:", error); res.status(500).json({ error: "Failed to fetch assistants" }); }
  });
  app.post("/api/assistants", async (req, res) => {
    const v = insertAssistantSchema.safeParse(req.body);
    if (!v.success) return res.status(400).json({ error: v.error.issues[0]?.message || "資料不正確" });
    try { res.status(201).json(await storage.createAssistant({ ...v.data, surveyorId: v.data.surveyorId || null })); }
    catch (error: any) { res.status(error?.code === "23505" ? 409 : 500).json({ error: error?.code === "23505" ? "已有同名的助理" : "新增失敗" }); }
  });
  app.patch("/api/assistants/:id", async (req, res) => {
    const v = updateAssistantSchema.safeParse(req.body);
    if (!v.success) return res.status(400).json({ error: v.error.issues[0]?.message || "資料不正確" });
    try {
      const a = await storage.updateAssistant(req.params.id, "surveyorId" in v.data ? { ...v.data, surveyorId: v.data.surveyorId || null } : v.data);
      if (!a) return res.status(404).json({ error: "Assistant not found" });
      res.json(a);
    } catch (error: any) { res.status(error?.code === "23505" ? 409 : 500).json({ error: error?.code === "23505" ? "已有同名的助理" : "更新失敗" }); }
  });
  app.delete("/api/assistants/:id", async (req, res) => {
    try { (await storage.deleteAssistant(req.params.id)) ? res.status(204).send() : res.status(404).json({ error: "Assistant not found" }); }
    catch (error) { console.error("Error deleting assistant:", error); res.status(500).json({ error: "刪除失敗" }); }
  });

  app.get("/api/assistant-leaves", async (req, res) => {
    try { res.json(await storage.getAssistantLeaves(req.query.includePast === "true")); }
    catch (error) { console.error("Error fetching assistant leaves:", error); res.status(500).json({ error: "Failed to fetch assistant leaves" }); }
  });
  app.post("/api/assistant-leaves", async (req, res) => {
    const v = insertAssistantLeaveSchema.safeParse(req.body);
    if (!v.success) return res.status(400).json({ error: "Validation failed", details: v.error.flatten() });
    if (v.data.startDatetime >= v.data.endDatetime) return res.status(400).json({ error: "開始時間必須早於結束時間" });
    try {
      const created = await storage.createAssistantLeave(v.data);
      const keptId = await mergeAfterSave(created.id);
      res.status(201).json(keptId === created.id ? (await storage.getAssistantLeave(created.id)) ?? created : { ...((await storage.getAssistantLeave(keptId)) ?? created), merged: true });
    }
    catch (error) { console.error("Error creating assistant leave:", error); res.status(500).json({ error: "登記失敗" }); }
  });
  app.patch("/api/assistant-leaves/:id", async (req, res) => {
    const v = insertAssistantLeaveSchema.partial().safeParse(req.body);
    if (!v.success) return res.status(400).json({ error: "Validation failed", details: v.error.flatten() });
    try {
      const cur = await storage.getAssistantLeave(req.params.id);
      if (!cur) return res.status(404).json({ error: "Leave not found" });
      if ((v.data.startDatetime ?? cur.startDatetime) >= (v.data.endDatetime ?? cur.endDatetime)) return res.status(400).json({ error: "開始時間必須早於結束時間" });
      const updated = await storage.updateAssistantLeave(req.params.id, v.data);
      const keptId = await mergeAfterSave(req.params.id);
      res.json(keptId === req.params.id ? (await storage.getAssistantLeave(keptId)) ?? updated : { ...((await storage.getAssistantLeave(keptId)) ?? updated), merged: true });
    } catch (error) { console.error("Error updating assistant leave:", error); res.status(500).json({ error: "更新失敗" }); }
  });
  app.delete("/api/assistant-leaves/:id", async (req, res) => {
    try {
      const row = await storage.getAssistantLeave(req.params.id);
      if (!row) return res.status(404).json({ error: "Leave not found" });
      await storage.deleteAssistantLeave(req.params.id);
      res.json({ success: true, deleted: row });
    } catch (error) { console.error("Error deleting assistant leave:", error); res.status(500).json({ error: "刪除失敗" }); }
  });
  app.post("/api/assistant-leaves/restore", async (req, res) => {
    try {
      const row = req.body?.leave;
      if (!row?.id || !row.assistantId || !row.startDatetime) return res.status(400).json({ error: "資料不完整" });
      const restored = await storage.restoreAssistantLeave(row);
      await mergeAfterSave(restored.id);
      res.json(restored);
    } catch (error: any) { res.status(error?.status || 500).json({ error: error?.message || "Failed to restore leave" }); }
  });

  app.post("/api/leaves/restore", async (req, res) => {
    try {
      const row = req.body?.leave;
      if (!row?.id || !row.surveyorName || !row.startDatetime) return res.status(400).json({ error: "資料不完整" });
      const restored = await storage.restoreLeave(row);
      await mergeAfterSave(restored.id);
      res.json(restored);
    } catch (error: any) {
      console.error("Error restoring leave:", error);
      res.status(error?.status || 500).json({ error: error?.message || "Failed to restore leave" });
    }
  });

  // ===== Public Leave API（HERMES，需 x-leave-api-key）=====

  const leaveApiKeyMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const configured = process.env.LEAVE_API_KEY;
    if (!configured) {
      return res.status(503).json({ error: "LEAVE_API_KEY not configured" });
    }
    const provided = req.header("x-leave-api-key");
    if (!provided) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const providedBuf = Buffer.from(provided);
    const configuredBuf = Buffer.from(configured);
    if (providedBuf.length !== configuredBuf.length || !crypto.timingSafeEqual(providedBuf, configuredBuf)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };

  const publicLeaveExternalIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

  const publicLeavePutSchema = z.object({
    startDatetime: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
    endDatetime: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
    leaveType: leaveTypeField,
    reason: z.string().nullable().optional(),
  });

  // 新增或更新本人的請假（依外部編號 upsert）；衝突不擋寫入，一併回傳衝突清單
  app.put("/api/public/leaves/:externalId", leaveApiKeyMiddleware, async (req, res) => {
    try {
      const externalId = req.params.externalId;
      if (!publicLeaveExternalIdPattern.test(externalId)) {
        return res.status(400).json({ error: "Invalid externalId" });
      }

      const parsed = publicLeavePutSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }

      const { startDatetime, endDatetime, leaveType = "休假", reason = null } = parsed.data;
      if (startDatetime >= endDatetime) {
        return res.status(400).json({ error: "開始時間必須早於結束時間" });
      }

      const surveyorName = (process.env.LEAVE_API_SURVEYOR_NAME ?? "").trim();
      if (!surveyorName) {
        return res.status(503).json({ error: "LEAVE_API_SURVEYOR_NAME not configured" });
      }

      const surveyorsList = await storage.getAllSurveyors();
      const surveyor = surveyorsList.find(s => s.name === surveyorName);
      if (!surveyor) {
        return res.status(422).json({ error: `找不到測量員：${surveyorName}` });
      }

      const { leave, created } = await storage.upsertLeaveByExternalId(externalId, {
        surveyorId: surveyor.id,
        surveyorName: surveyor.name,
        leaveType,
        startDatetime,
        endDatetime,
        reason,
      });

      const conflicts = await findLeaveConflicts(surveyor.name, startDatetime, endDatetime);
      res.status(created ? 201 : 200).json({
        leave,
        created,
        conflicts: conflictResponse(conflicts).conflicts,
      });
    } catch (error) {
      console.error("Error upserting public leave:", error);
      res.status(500).json({ error: "Failed to upsert leave" });
    }
  });

  // 依外部編號刪除本人的請假
  app.delete("/api/public/leaves/:externalId", leaveApiKeyMiddleware, async (req, res) => {
    try {
      const externalId = req.params.externalId;
      if (!publicLeaveExternalIdPattern.test(externalId)) {
        return res.status(400).json({ error: "Invalid externalId" });
      }

      const deleted = await storage.deleteLeaveByExternalId(externalId);
      if (!deleted) {
        return res.status(404).json({ error: "Leave not found" });
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting public leave:", error);
      res.status(500).json({ error: "Failed to delete leave" });
    }
  });

  // ===== Case Types API =====

  app.get("/api/case-types", async (req, res) => {
    try {
      const types = await storage.getAllCaseTypes();
      res.json(types);
    } catch (error) {
      console.error("Error fetching case types:", error);
      res.status(500).json({ error: "Failed to fetch case types" });
    }
  });

  app.post("/api/case-types", async (req, res) => {
    try {
      const validationResult = insertCaseTypeSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({
          error: "Validation failed",
          details: validationResult.error.flatten()
        });
      }
      const caseType = await storage.createCaseType(validationResult.data);
      res.status(201).json(caseType);
    } catch (error) {
      console.error("Error creating case type:", error);
      res.status(500).json({ error: "Failed to create case type" });
    }
  });

  app.put("/api/case-types/order", async (req, res) => {
    try {
      const parsed = orderSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
      await storage.reorderCaseTypes(parsed.data.ids);
      res.json(await storage.getAllCaseTypes());
    } catch (error) {
      console.error("Error reordering case types:", error);
      res.status(500).json({ error: "Failed to reorder case types" });
    }
  });

  app.patch("/api/case-types/:id", async (req, res) => {
    try {
      const caseType = await storage.updateCaseType(req.params.id, req.body);
      if (!caseType) {
        return res.status(404).json({ error: "Case type not found" });
      }
      res.json(caseType);
    } catch (error) {
      console.error("Error updating case type:", error);
      res.status(500).json({ error: "Failed to update case type" });
    }
  });

  app.delete("/api/case-types/:id", async (req, res) => {
    try {
      const deleted = await storage.deleteCaseType(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Case type not found" });
      }
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting case type:", error);
      res.status(500).json({ error: "Failed to delete case type" });
    }
  });

  // ===== 工作日調整 API（月曆「調整工作日」）=====
  // 國定假日（內建＋自動取得的年度）與週末補班日；前端併進 shared/holidays 後判斷工作日
  app.get("/api/holidays", (_req, res) => {
    res.json({ holidays: TW_HOLIDAYS, makeup: TW_MAKEUP, years: holidayYears() });
  });

  app.get("/api/workdays", async (_req, res) => {
    try {
      res.json(await storage.getWorkdayOverrides());
    } catch (error) {
      console.error("Error fetching workday overrides:", error);
      res.status(500).json({ error: "Failed to fetch workday overrides" });
    }
  });

  app.put("/api/workdays/:date", async (req, res) => {
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) return res.status(400).json({ error: "日期格式錯誤" });
      const parsed = workdayOverrideSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
      res.json(await storage.setWorkdayOverride(req.params.date, parsed.data.kind, parsed.data.label?.trim() || null));
    } catch (error) {
      console.error("Error saving workday override:", error);
      res.status(500).json({ error: "Failed to save workday override" });
    }
  });

  app.delete("/api/workdays/:date", async (req, res) => {
    try {
      await storage.deleteWorkdayOverride(req.params.date);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting workday override:", error);
      res.status(500).json({ error: "Failed to delete workday override" });
    }
  });

  // ===== 段資料管理 API（v2.41.0）：內建地段 + 手動新增／修改的地段 =====
  app.get("/api/land-sections", async (_req, res) => {
    try {
      res.json({ builtIn: BUILTIN_LAND_SECTIONS, custom: await storage.getLandSections() });
    } catch (error) {
      console.error("Error fetching land sections:", error);
      res.status(500).json({ error: "Failed to fetch land sections" });
    }
  });

  app.post("/api/land-sections", async (req, res) => {
    const v = landSectionSchema.safeParse(req.body);
    if (!v.success) return res.status(400).json({ error: v.error.issues[0]?.message || "資料不正確" });
    try {
      // 同名的現行地段已有別的代碼時擋下來，避免選單出現兩個一樣的段名
      const dup = LAND_SECTIONS.find((x) => x.name === v.data.name && x.township === v.data.township && x.code !== v.data.code);
      if (dup && !v.data.retired) return res.status(409).json({ error: `${v.data.township}${v.data.name} 已經是段代碼 ${dup.code}` });
      const row = await storage.upsertLandSection(v.data);
      await reloadLandSections();
      // 新增或修改段之後，這個段還沒有座標的案件重新查一次（之前因為不認得這個段而查不到）
      const retry = v.data.retired ? 0 : await relookupSections([v.data.name]);
      res.json({ ...row, relookup: retry });
    } catch (error) {
      console.error("Error saving land section:", error);
      res.status(500).json({ error: "儲存失敗" });
    }
  });

  app.delete("/api/land-sections/:code", async (req, res) => {
    try {
      const ok = await storage.deleteLandSection(req.params.code);
      await reloadLandSections();
      ok ? res.status(204).send() : res.status(404).json({ error: "找不到這個段" });
    } catch (error) {
      console.error("Error deleting land section:", error);
      res.status(500).json({ error: "刪除失敗" });
    }
  });

  // ===== Agents API（代理人資訊）=====

  app.get("/api/agents", async (_req, res) => {
    try {
      res.json(await storage.getAllAgents());
    } catch (error) {
      console.error("Error fetching agents:", error);
      res.status(500).json({ error: "Failed to fetch agents" });
    }
  });

  app.post("/api/agents", async (req, res) => {
    try {
      const validationResult = insertAgentSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ error: "Validation failed", details: validationResult.error.flatten() });
      }
      res.status(201).json(await storage.createAgent(validationResult.data));
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ error: "代理人名稱已存在" });
      console.error("Error creating agent:", error);
      res.status(500).json({ error: "Failed to create agent" });
    }
  });

  app.patch("/api/agents/:id", async (req, res) => {
    try {
      const validationResult = updateAgentSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({ error: "Validation failed", details: validationResult.error.flatten() });
      }
      const agent = await storage.updateAgent(req.params.id, validationResult.data);
      if (!agent) return res.status(404).json({ error: "Agent not found" });
      res.json(agent);
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ error: "代理人名稱已存在" });
      console.error("Error updating agent:", error);
      res.status(500).json({ error: "Failed to update agent" });
    }
  });

  app.delete("/api/agents/:id", async (req, res) => {
    try {
      const deleted = await storage.deleteAgent(req.params.id);
      if (!deleted) return res.status(404).json({ error: "Agent not found" });
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting agent:", error);
      res.status(500).json({ error: "Failed to delete agent" });
    }
  });

  // ===== Smart Surveyor Recommendation API =====
  
  // Initialize default case types on startup
  storage.initializeDefaultCaseTypes().catch(err => {
    console.error("Failed to initialize default case types:", err);
  });

  return httpServer;
}
