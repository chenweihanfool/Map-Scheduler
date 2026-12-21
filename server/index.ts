import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "http";
import { upgradeAgents, upgradeCaseTypeAliases, upgradeCourtFields, upgradeLeaveType, upgradeLeaveExternalId, upgradeCaseUpdatedAt, upgradeTimeFormat, upgradeAssistants, upgradePostponeFields, upgradeReceiveFields, upgradeSurveyorColor, upgradeWorkdayOverrides, upgradeTripClassType, upgradeLandSections, upgradeCaseHelpers } from "./schema-upgrade";
import { reloadLandSections, relookupCustomSections } from "./routes";
import { upgradeHolidays, scheduleHolidaySync } from "./holidays-sync";
import { mergeConsecutiveLeaves } from "./leave-merge";

const app = express();
const httpServer = createServer(app);

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);

app.use(express.urlencoded({ extended: false }));

// 允許「測量案件排程」等其他網頁讀取案件、測量員清單、請假、段資料、國定假日與查座標（只開放 GET，不開放新增、修改、刪除）
app.use(["/api/cases", "/api/surveyors", "/api/leaves", "/api/land-sections", "/api/holidays", "/api/geocode"], (req, res, next) => {
  if (req.method === "GET") res.setHeader("Access-Control-Allow-Origin", "*");
  next();
});

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      log(logLine);
    }
  });

  next();
});

(async () => {
  await upgradeReceiveFields();
  await upgradeAgents();
  await upgradeLeaveType();
  await upgradeCourtFields();
  await upgradeCaseTypeAliases();
  await upgradePostponeFields();
  await upgradeSurveyorColor();
  await upgradeWorkdayOverrides();
  await upgradeLeaveExternalId();
  await upgradeCaseUpdatedAt();
  await upgradeTimeFormat();
  await upgradeAssistants();
  await upgradeTripClassType();
  await upgradeLandSections();
  await upgradeHolidays();
  scheduleHolidaySync();   // 國定假日：今年、明年沒有資料時自動取得
  await upgradeCaseHelpers();
  await reloadLandSections();
  void relookupCustomSections();   // 手動新增的段：之前查不到座標的案件重新查
  // 一天一天登記的連續請假，啟動時先整理一次（之後每次存檔也會整理）
  await mergeConsecutiveLeaves().catch((error) => console.error("連續請假合併失敗：", error));
  await registerRoutes(httpServer, app);

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    res.status(status).json({ message });
    throw err;
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // Azure App Service sets PORT itself; this app just needs to listen on it
  // and bind all interfaces so App Service's own reverse proxy can reach it.
  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen(port, () => {
    log(`serving on port ${port}`);
  });
})();
