import { 
  users, surveyCases, surveyors, systemSettings, surveyorLeaves, caseTypes, assistants, assistantLeaves,
  type User, type InsertUser,
  type SurveyCase, type InsertSurveyCase, type UpdateSurveyCase,
  type Surveyor, type InsertSurveyor, type UpdateSurveyor,
  type SystemSettings, type UpdateSettings,
  type SurveyorLeave, type InsertSurveyorLeave,
  type Assistant, type AssistantLeave, type InsertAssistant, type InsertAssistantLeave,
  type CoordinateStatus,
  type CaseTypeRecord, type InsertCaseType,
  type Agent, type InsertAgent, agents,
  DEFAULT_CASE_TYPES,
  POSTPONED,
  isMultiDay, lastDateOf, addDaysIso, daysBetween,
  POSTPONE_SYNC_FIELDS,
  isPostponed,
  workdayOverrides,
  landSections,
  type LandSectionRow,
  type WorkdayOverride,
} from "@shared/schema";
import { db } from "./db";
import { eq, desc, asc, and, gte, lte, or, ilike, sql, getTableColumns } from "drizzle-orm";

// v2.45.1 「今天」以台灣時間（UTC+8）為準；原本用 UTC，台灣早上 8 點前會把昨天的請假也算進來
const taiwanToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

// HERMES 請假 API upsert 時會寫入的欄位（externalId 由方法參數決定，不在此列）
export type LeaveUpsertData = {
  surveyorId: string;
  surveyorName: string;
  leaveType: string;
  startDatetime: string;
  endDatetime: string;
  reason: string | null;
};

export interface IStorage {
  getUser(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  
  getAllCases(): Promise<SurveyCase[]>;
  searchCases(query: string): Promise<SurveyCase[]>;
  getCase(id: string): Promise<SurveyCase | undefined>;
  createCase(data: InsertSurveyCase): Promise<SurveyCase>;
  updateCase(id: string, data: UpdateSurveyCase): Promise<SurveyCase | undefined>;
  deleteCase(id: string): Promise<boolean>;
  postponeCase(id: string, reason: string, date?: string, time?: string): Promise<{ original: SurveyCase; copy?: SurveyCase }>;
  cancelPostpone(id: string): Promise<SurveyCase | undefined>;
  syncPostponeChain(id: string): Promise<SurveyCase[]>;
  updateCaseCoordinates(id: string, longitude: number | null, latitude: number | null, status: CoordinateStatus, source?: string): Promise<SurveyCase | undefined>;

  getAllSurveyors(): Promise<Surveyor[]>;
  getSurveyor(id: string): Promise<Surveyor | undefined>;
  createSurveyor(data: InsertSurveyor): Promise<Surveyor>;
  updateSurveyor(id: string, data: UpdateSurveyor): Promise<Surveyor | undefined>;
  deleteSurveyor(id: string): Promise<boolean>;
  reorderSurveyors(ids: string[]): Promise<void>;
  addPointsToSurveyor(id: string, points: number): Promise<Surveyor | undefined>;

  getSettings(): Promise<SystemSettings>;
  updateSettings(data: UpdateSettings): Promise<SystemSettings>;

  getAllLeaves(includePast?: boolean): Promise<SurveyorLeave[]>;
  getLeave(id: string): Promise<SurveyorLeave | undefined>;
  getLeavesByDate(date: string): Promise<SurveyorLeave[]>;
  getLeavesBySurveyor(surveyorId: string): Promise<SurveyorLeave[]>;
  createLeave(data: InsertSurveyorLeave): Promise<SurveyorLeave>;
  updateLeave(id: string, data: Partial<InsertSurveyorLeave>): Promise<SurveyorLeave | undefined>;
  deleteLeave(id: string): Promise<boolean>;
  restoreCase(row: SurveyCase): Promise<SurveyCase>;
  restoreLeave(row: SurveyorLeave): Promise<SurveyorLeave>;

  getAssistants(): Promise<Assistant[]>;
  createAssistant(data: InsertAssistant): Promise<Assistant>;
  updateAssistant(id: string, data: Partial<InsertAssistant>): Promise<Assistant | undefined>;
  deleteAssistant(id: string): Promise<boolean>;
  getAssistantLeaves(includePast?: boolean): Promise<AssistantLeave[]>;
  getAssistantLeave(id: string): Promise<AssistantLeave | undefined>;
  createAssistantLeave(data: InsertAssistantLeave): Promise<AssistantLeave>;
  updateAssistantLeave(id: string, data: Partial<InsertAssistantLeave>): Promise<AssistantLeave | undefined>;
  deleteAssistantLeave(id: string): Promise<boolean>;
  restoreAssistantLeave(row: AssistantLeave): Promise<AssistantLeave>;
  getLeaveByExternalId(externalId: string): Promise<SurveyorLeave | undefined>;
  upsertLeaveByExternalId(externalId: string, data: LeaveUpsertData): Promise<{ leave: SurveyorLeave; created: boolean }>;
  deleteLeaveByExternalId(externalId: string): Promise<boolean>;

  getAllCaseTypes(): Promise<CaseTypeRecord[]>;
  createCaseType(data: InsertCaseType): Promise<CaseTypeRecord>;
  updateCaseType(id: string, data: Partial<InsertCaseType>): Promise<CaseTypeRecord | undefined>;
  deleteCaseType(id: string): Promise<boolean>;
  reorderCaseTypes(ids: string[]): Promise<void>;
  initializeDefaultCaseTypes(): Promise<void>;
  getWorkdayOverrides(): Promise<WorkdayOverride[]>;
  setWorkdayOverride(date: string, kind: string, label: string | null): Promise<WorkdayOverride>;
  deleteWorkdayOverride(date: string): Promise<boolean>;
  getLandSections(): Promise<LandSectionRow[]>;
  upsertLandSection(row: { code: string; name: string; township: string; retired: boolean }): Promise<LandSectionRow>;
  deleteLandSection(code: string): Promise<boolean>;
  getAllAgents(): Promise<Agent[]>;
  createAgent(data: InsertAgent): Promise<Agent>;
  updateAgent(id: string, data: Partial<InsertAgent>): Promise<Agent | undefined>;
  deleteAgent(id: string): Promise<boolean>;
}

export class DatabaseStorage implements IStorage {
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user || undefined;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user || undefined;
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async getAllCases(): Promise<SurveyCase[]> {
    return db.select().from(surveyCases).orderBy(desc(surveyCases.createdAt));
  }

  async searchCases(query: string): Promise<SurveyCase[]> {
    const searchPattern = `%${query}%`;
    return db.select().from(surveyCases)
      .where(
        or(
          ilike(surveyCases.caseNumber, searchPattern),
          ilike(surveyCases.receiveWord, searchPattern),
          ilike(surveyCases.landParcel, searchPattern),
          ilike(surveyCases.owner, searchPattern),
          ilike(surveyCases.courtDivision, searchPattern),
          ilike(surveyCases.courtDocNo, searchPattern),
          sql`${surveyCases.subs}::text ilike ${searchPattern}`,
          sql`${surveyCases.helpers}::text ilike ${searchPattern}`,
          ilike(surveyCases.agent, searchPattern),
          ilike(surveyCases.surveyor, searchPattern)
        )
      )
      .orderBy(desc(surveyCases.createdAt));
  }

  async getCase(id: string): Promise<SurveyCase | undefined> {
    const [surveyCase] = await db.select().from(surveyCases).where(eq(surveyCases.id, id));
    return surveyCase || undefined;
  }

  async createCase(data: InsertSurveyCase): Promise<SurveyCase> {
    const [surveyCase] = await db.insert(surveyCases).values({
      ...data,
      coordinateStatus: "pending",
    }).returning();
    return surveyCase;
  }

  async updateCase(id: string, data: UpdateSurveyCase): Promise<SurveyCase | undefined> {
    const [surveyCase] = await db
      .update(surveyCases)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(surveyCases.id, id))
      .returning();
    return surveyCase || undefined;
  }

  // 延期：原案件標「延期」留在原日期；有延期日期時，複製一筆到新日期（座標一起複製），兩筆互相連結
  async postponeCase(id: string, reason: string, date?: string, time?: string): Promise<{ original: SurveyCase; copy?: SurveyCase }> {
    return db.transaction(async (tx) => {
      const [orig] = await tx.select().from(surveyCases).where(eq(surveyCases.id, id));
      if (!orig) throw Object.assign(new Error("Case not found"), { status: 404 });
      if (orig.postponedToId) throw Object.assign(new Error("這件已經延期到其他日期"), { status: 409 });
      const reasonValue = reason.trim() || orig.postponeReason || null;
      if (!date) {
        const [original] = await tx.update(surveyCases).set({ status: POSTPONED, postponeReason: reasonValue, updatedAt: new Date() }).where(eq(surveyCases.id, id)).returning();
        return { original };
      }
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = orig;
      const [copy] = await tx.insert(surveyCases).values({
        ...rest,
        surveyDate: date,
        endDate: isMultiDay(orig) ? addDaysIso(lastDateOf(orig), daysBetween(orig.surveyDate, date)) : null,   // 多日作業：天數不變
        scheduledTime: time || orig.scheduledTime,
        status: null,
        postponeReason: null,
        postponedToId: null,
        postponedToDate: null,
        postponedToTime: null,
        postponedFromId: orig.id,
        postponedFromDate: orig.surveyDate,
        postponedFromTime: orig.scheduledTime,
      }).returning();
      const [original] = await tx.update(surveyCases).set({
        status: POSTPONED,
        postponeReason: reasonValue,
        postponedToId: copy.id,
        postponedToDate: copy.surveyDate,
        postponedToTime: copy.scheduledTime,
        updatedAt: new Date(),
      }).where(eq(surveyCases.id, id)).returning();
      return { original, copy };
    });
  }

  // 取消延期：可對原案件或延期後的新案件操作。刪除新案件，原案件恢復成一般案件
  async cancelPostpone(id: string): Promise<SurveyCase | undefined> {
    return db.transaction(async (tx) => {
      const [c] = await tx.select().from(surveyCases).where(eq(surveyCases.id, id));
      if (!c) return undefined;
      const origId = c.postponedFromId && !isPostponed(c) ? c.postponedFromId : c.id;
      const [orig] = await tx.select().from(surveyCases).where(eq(surveyCases.id, origId));
      if (!orig) throw Object.assign(new Error("找不到原案件"), { status: 404 });
      if (orig.postponedToId) {
        const [copy] = await tx.select().from(surveyCases).where(eq(surveyCases.id, orig.postponedToId));
        if (copy?.postponedToId) throw Object.assign(new Error("延期後的新案件又再延期了，請先取消後面的延期"), { status: 409 });
        if (copy) await tx.delete(surveyCases).where(eq(surveyCases.id, copy.id));
      }
      const [updated] = await tx.update(surveyCases).set({
        status: null, postponeReason: null, postponedToId: null, postponedToDate: null, postponedToTime: null, updatedAt: new Date(),
      }).where(eq(surveyCases.id, orig.id)).returning();
      return updated;
    });
  }

  // 延期前後的案件互相連動：把這件的共用欄位寫到整串延期鏈的其他案件，並更新彼此記錄的日期時間；回傳有變動的其他案件
  async syncPostponeChain(id: string): Promise<SurveyCase[]> {
    const all = await db.select().from(surveyCases);
    const byId = new Map(all.map((c) => [c.id, c]));
    const src = byId.get(id);
    if (!src) return [];
    const chain = new Set<string>([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const cid of Array.from(chain)) {
        const c = byId.get(cid)!;
        for (const nid of [c.postponedFromId, c.postponedToId]) if (nid && byId.has(nid) && !chain.has(nid)) { chain.add(nid); grew = true; }
      }
    }
    const shared = Object.fromEntries(POSTPONE_SYNC_FIELDS.map((f) => [f, src[f] ?? null])) as Partial<SurveyCase>;
    const changed: SurveyCase[] = [];
    for (const cid of Array.from(chain)) {
      const c = byId.get(cid)!;
      const to = c.postponedToId ? byId.get(c.postponedToId) : undefined, from = c.postponedFromId ? byId.get(c.postponedFromId) : undefined;
      const patch: Partial<SurveyCase> = cid === id ? {} : { ...shared };
      if (to) Object.assign(patch, { postponedToDate: to.surveyDate, postponedToTime: to.scheduledTime });
      if (from) Object.assign(patch, { postponedFromDate: from.surveyDate, postponedFromTime: from.scheduledTime });
      const diff = Object.entries(patch).some(([k, v]) => JSON.stringify((c as any)[k] ?? null) !== JSON.stringify(v ?? null));
      if (!diff) continue;
      const [u] = await db.update(surveyCases).set({ ...(patch as any), updatedAt: new Date() }).where(eq(surveyCases.id, cid)).returning();
      if (cid !== id) changed.push(u);
    }
    return changed;
  }

  // 復原刪除：用原本的 id 與全部欄位放回去，並接回延期連結（與 deleteCase 清掉的相反）
  async restoreCase(row: SurveyCase): Promise<SurveyCase> {
    const cols = Object.keys(getTableColumns(surveyCases));
    const values: any = Object.fromEntries(Object.entries(row).filter(([k]) => cols.includes(k)));
    for (const k of ["createdAt", "updatedAt"]) if (values[k]) values[k] = new Date(values[k]);
    values.updatedAt = new Date();
    const [c] = await db.insert(surveyCases).values(values).onConflictDoNothing().returning();
    if (!c) throw Object.assign(new Error("這件案件已經存在"), { status: 409 });
    if (c.postponedFromId) await db.update(surveyCases).set({ postponedToId: c.id, postponedToDate: c.surveyDate, postponedToTime: c.scheduledTime }).where(eq(surveyCases.id, c.postponedFromId));
    if (c.postponedToId) await db.update(surveyCases).set({ postponedFromId: c.id, postponedFromDate: c.surveyDate, postponedFromTime: c.scheduledTime }).where(eq(surveyCases.id, c.postponedToId));
    return c;
  }

  async restoreLeave(row: SurveyorLeave): Promise<SurveyorLeave> {
    const cols = Object.keys(getTableColumns(surveyorLeaves));
    const values: any = Object.fromEntries(Object.entries(row).filter(([k]) => cols.includes(k)));
    for (const k of ["createdAt", "updatedAt"]) if (values[k]) values[k] = new Date(values[k]);
    const [l] = await db.insert(surveyorLeaves).values(values).onConflictDoNothing().returning();
    if (!l) throw Object.assign(new Error("這筆請假已經存在"), { status: 409 });
    return l;
  }

  async deleteCase(id: string): Promise<boolean> {
    const result = await db.delete(surveyCases).where(eq(surveyCases.id, id)).returning();
    const gone = result[0];
    if (gone) {
      // 清掉延期連結：刪的是新案件 → 原案件變回「延期・未排日期」；刪的是原案件 → 新案件不再記錄來源
      if (gone.postponedFromId) await db.update(surveyCases).set({ postponedToId: null, postponedToDate: null, postponedToTime: null }).where(eq(surveyCases.id, gone.postponedFromId));
      if (gone.postponedToId) await db.update(surveyCases).set({ postponedFromId: null, postponedFromDate: null, postponedFromTime: null }).where(eq(surveyCases.id, gone.postponedToId));
    }
    return result.length > 0;
  }

  async updateCaseCoordinates(
    id: string, 
    longitude: number | null, 
    latitude: number | null, 
    status: CoordinateStatus,
    source?: string
  ): Promise<SurveyCase | undefined> {
    const [surveyCase] = await db
      .update(surveyCases)
      .set({ 
        longitude, 
        latitude, 
        coordinateStatus: status,
        coordinateSource: source || null,
      })
      .where(eq(surveyCases.id, id))
      .returning();
    return surveyCase || undefined;
  }

  async getAllSurveyors(): Promise<Surveyor[]> {
    return db.select().from(surveyors).orderBy(asc(surveyors.sortOrder));
  }

  async reorderSurveyors(ids: string[]): Promise<void> {
    await db.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i++) {
        await tx.update(surveyors).set({ sortOrder: i }).where(eq(surveyors.id, ids[i]));
      }
    });
  }

  async getSurveyor(id: string): Promise<Surveyor | undefined> {
    const [surveyor] = await db.select().from(surveyors).where(eq(surveyors.id, id));
    return surveyor || undefined;
  }

  async createSurveyor(data: InsertSurveyor): Promise<Surveyor> {
    const allSurveyors = await this.getAllSurveyors();
    const maxSortOrder = allSurveyors.length > 0 
      ? Math.max(...allSurveyors.map(s => s.sortOrder)) 
      : -1;
    
    const [surveyor] = await db.insert(surveyors).values({
      ...data,
      sortOrder: data.sortOrder ?? maxSortOrder + 1,
    }).returning();
    return surveyor;
  }

  async updateSurveyor(id: string, data: UpdateSurveyor): Promise<Surveyor | undefined> {
    const [surveyor] = await db
      .update(surveyors)
      .set(data)
      .where(eq(surveyors.id, id))
      .returning();
    return surveyor || undefined;
  }

  async deleteSurveyor(id: string): Promise<boolean> {
    const result = await db.delete(surveyors).where(eq(surveyors.id, id)).returning();
    return result.length > 0;
  }

  async addPointsToSurveyor(id: string, points: number): Promise<Surveyor | undefined> {
    const surveyor = await this.getSurveyor(id);
    if (!surveyor) return undefined;
    
    const [updated] = await db
      .update(surveyors)
      .set({ points: surveyor.points + points })
      .where(eq(surveyors.id, id))
      .returning();
    return updated || undefined;
  }

  async getSettings(): Promise<SystemSettings> {
    const [settings] = await db.select().from(systemSettings).where(eq(systemSettings.id, "default"));
    if (settings) return settings;
    
    const [newSettings] = await db.insert(systemSettings).values({
      id: "default",
      assignmentMode: "sequential",
      caseTypeWeights: {},
    }).returning();
    return newSettings;
  }

  async updateSettings(data: UpdateSettings): Promise<SystemSettings> {
    await this.getSettings();
    
    const [settings] = await db
      .update(systemSettings)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(systemSettings.id, "default"))
      .returning();
    return settings;
  }

  async getAllLeaves(includePast = false): Promise<SurveyorLeave[]> {
    if (includePast) {
      return db.select().from(surveyorLeaves).orderBy(asc(surveyorLeaves.startDatetime));
    }
    const todayStart = `${taiwanToday()} 00:00`;
    return db.select().from(surveyorLeaves)
      .where(gte(surveyorLeaves.endDatetime, todayStart))
      .orderBy(asc(surveyorLeaves.startDatetime));
  }

  async getLeave(id: string): Promise<SurveyorLeave | undefined> {
    const [leave] = await db.select().from(surveyorLeaves).where(eq(surveyorLeaves.id, id));
    return leave || undefined;
  }

  async getLeavesByDate(date: string): Promise<SurveyorLeave[]> {
    // Returns leaves that overlap with the given date (YYYY-MM-DD)
    const dayStart = `${date} 00:00`;
    const dayEnd = `${date} 23:59`;
    const all = await db.select().from(surveyorLeaves);
    return all.filter(l => l.startDatetime <= dayEnd && l.endDatetime >= dayStart);
  }

  async getLeavesBySurveyor(surveyorId: string): Promise<SurveyorLeave[]> {
    return db.select().from(surveyorLeaves)
      .where(eq(surveyorLeaves.surveyorId, surveyorId))
      .orderBy(asc(surveyorLeaves.startDatetime));
  }

  async createLeave(data: InsertSurveyorLeave): Promise<SurveyorLeave> {
    const [leave] = await db.insert(surveyorLeaves).values(data).returning();
    return leave;
  }

  async updateLeave(id: string, data: Partial<InsertSurveyorLeave>): Promise<SurveyorLeave | undefined> {
    const [leave] = await db
      .update(surveyorLeaves)
      .set(data)
      .where(eq(surveyorLeaves.id, id))
      .returning();
    return leave || undefined;
  }

  // ===== 助理 =====
  async getAssistants(): Promise<Assistant[]> {
    return db.select().from(assistants).orderBy(asc(assistants.sortOrder), asc(assistants.name));
  }
  async createAssistant(data: InsertAssistant): Promise<Assistant> {
    const [a] = await db.insert(assistants).values(data).returning();
    return a;
  }
  async updateAssistant(id: string, data: Partial<InsertAssistant>): Promise<Assistant | undefined> {
    const [a] = await db.update(assistants).set(data).where(eq(assistants.id, id)).returning();
    if (a && data.name) await db.update(assistantLeaves).set({ assistantName: a.name }).where(eq(assistantLeaves.assistantId, id));
    return a || undefined;
  }
  async deleteAssistant(id: string): Promise<boolean> {
    const r = await db.delete(assistants).where(eq(assistants.id, id)).returning();
    return r.length > 0;
  }
  async getAssistantLeaves(includePast = false): Promise<AssistantLeave[]> {
    if (includePast) return db.select().from(assistantLeaves).orderBy(asc(assistantLeaves.startDatetime));
    const todayStart = `${taiwanToday()} 00:00`;
    return db.select().from(assistantLeaves).where(gte(assistantLeaves.endDatetime, todayStart)).orderBy(asc(assistantLeaves.startDatetime));
  }
  async getAssistantLeave(id: string): Promise<AssistantLeave | undefined> {
    const [l] = await db.select().from(assistantLeaves).where(eq(assistantLeaves.id, id));
    return l || undefined;
  }
  async createAssistantLeave(data: InsertAssistantLeave): Promise<AssistantLeave> {
    const [l] = await db.insert(assistantLeaves).values(data).returning();
    return l;
  }
  async updateAssistantLeave(id: string, data: Partial<InsertAssistantLeave>): Promise<AssistantLeave | undefined> {
    const [l] = await db.update(assistantLeaves).set(data).where(eq(assistantLeaves.id, id)).returning();
    return l || undefined;
  }
  async deleteAssistantLeave(id: string): Promise<boolean> {
    const r = await db.delete(assistantLeaves).where(eq(assistantLeaves.id, id)).returning();
    return r.length > 0;
  }
  async restoreAssistantLeave(row: AssistantLeave): Promise<AssistantLeave> {
    const cols = Object.keys(getTableColumns(assistantLeaves));
    const values: any = Object.fromEntries(Object.entries(row).filter(([k]) => cols.includes(k)));
    if (values.createdAt) values.createdAt = new Date(values.createdAt);
    const [l] = await db.insert(assistantLeaves).values(values).onConflictDoNothing().returning();
    if (!l) throw Object.assign(new Error("這筆請假已經存在"), { status: 409 });
    return l;
  }

  async deleteLeave(id: string): Promise<boolean> {
    const result = await db.delete(surveyorLeaves).where(eq(surveyorLeaves.id, id)).returning();
    return result.length > 0;
  }

  async getLeaveByExternalId(externalId: string): Promise<SurveyorLeave | undefined> {
    const [leave] = await db.select().from(surveyorLeaves).where(eq(surveyorLeaves.externalId, externalId));
    return leave || undefined;
  }

  async upsertLeaveByExternalId(externalId: string, data: LeaveUpsertData): Promise<{ leave: SurveyorLeave; created: boolean }> {
    const existing = await this.getLeaveByExternalId(externalId);
    if (existing) {
      const [leave] = await db.update(surveyorLeaves)
        .set({
          surveyorId: data.surveyorId,
          surveyorName: data.surveyorName,
          leaveType: data.leaveType,
          startDatetime: data.startDatetime,
          endDatetime: data.endDatetime,
          reason: data.reason,
        })
        .where(eq(surveyorLeaves.externalId, externalId))
        .returning();
      return { leave, created: false };
    }
    const [leave] = await db.insert(surveyorLeaves).values({ ...data, externalId }).returning();
    return { leave, created: true };
  }

  async deleteLeaveByExternalId(externalId: string): Promise<boolean> {
    const result = await db.delete(surveyorLeaves).where(eq(surveyorLeaves.externalId, externalId)).returning();
    return result.length > 0;
  }

  async getAllCaseTypes(): Promise<CaseTypeRecord[]> {
    return db.select().from(caseTypes).orderBy(asc(caseTypes.sortOrder));
  }

  async createCaseType(data: InsertCaseType): Promise<CaseTypeRecord> {
    const allTypes = await this.getAllCaseTypes();
    const maxSortOrder = allTypes.length > 0
      ? Math.max(...allTypes.map(t => t.sortOrder))
      : -1;

    const [caseType] = await db.insert(caseTypes).values({
      ...data,
      sortOrder: data.sortOrder ?? maxSortOrder + 1,
    }).returning();
    return caseType;
  }

  async reorderCaseTypes(ids: string[]): Promise<void> {
    await db.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i++) {
        await tx.update(caseTypes).set({ sortOrder: i }).where(eq(caseTypes.id, ids[i]));
      }
    });
  }

  async updateCaseType(id: string, data: Partial<InsertCaseType>): Promise<CaseTypeRecord | undefined> {
    const [caseType] = await db
      .update(caseTypes)
      .set(data)
      .where(eq(caseTypes.id, id))
      .returning();
    return caseType || undefined;
  }

  async deleteCaseType(id: string): Promise<boolean> {
    const result = await db.delete(caseTypes).where(eq(caseTypes.id, id)).returning();
    return result.length > 0;
  }

  async getWorkdayOverrides(): Promise<WorkdayOverride[]> {
    return db.select().from(workdayOverrides).orderBy(asc(workdayOverrides.date));
  }

  async setWorkdayOverride(date: string, kind: string, label: string | null): Promise<WorkdayOverride> {
    const [row] = await db.insert(workdayOverrides).values({ date, kind, label })
      .onConflictDoUpdate({ target: workdayOverrides.date, set: { kind, label } }).returning();
    return row;
  }

  async getLandSections(): Promise<LandSectionRow[]> {
    return db.select().from(landSections).orderBy(asc(landSections.code));
  }

  async upsertLandSection(row: { code: string; name: string; township: string; retired: boolean }): Promise<LandSectionRow> {
    const [r] = await db.insert(landSections).values(row)
      .onConflictDoUpdate({ target: landSections.code, set: { name: row.name, township: row.township, retired: row.retired } }).returning();
    return r;
  }

  async deleteLandSection(code: string): Promise<boolean> {
    const result = await db.delete(landSections).where(eq(landSections.code, code)).returning();
    return result.length > 0;
  }

  async deleteWorkdayOverride(date: string): Promise<boolean> {
    const result = await db.delete(workdayOverrides).where(eq(workdayOverrides.date, date)).returning();
    return result.length > 0;
  }

  async getAllAgents(): Promise<Agent[]> {
    return db.select().from(agents).orderBy(asc(agents.sortOrder), asc(agents.name));
  }

  async createAgent(data: InsertAgent): Promise<Agent> {
    const all = await this.getAllAgents();
    const maxOrder = all.reduce((m, a) => Math.max(m, a.sortOrder), -1);
    const [agent] = await db.insert(agents).values({ ...data, sortOrder: data.sortOrder ?? maxOrder + 1 }).returning();
    return agent;
  }

  async updateAgent(id: string, data: Partial<InsertAgent>): Promise<Agent | undefined> {
    const [agent] = await db.update(agents).set(data).where(eq(agents.id, id)).returning();
    return agent || undefined;
  }

  async deleteAgent(id: string): Promise<boolean> {
    const result = await db.delete(agents).where(eq(agents.id, id)).returning();
    return result.length > 0;
  }

  async initializeDefaultCaseTypes(): Promise<void> {
    const existing = await this.getAllCaseTypes();
    if (existing.length === 0) {
      for (let i = 0; i < DEFAULT_CASE_TYPES.length; i++) {
        await db.insert(caseTypes).values({
          name: DEFAULT_CASE_TYPES[i],
          sortOrder: i,
        }).onConflictDoNothing();
      }
    }
  }
}

export const storage = new DatabaseStorage();
