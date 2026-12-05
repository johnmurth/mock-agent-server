// src/server.ts

import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { AgentRegistry } from "./pillars/auth/register.js";
import { AuditStore } from "./shared/audit/store.js";
import { createLogger, type LogLevel, type Logger } from "./shared/logger.js";
import { createAuthRouter } from "./pillars/auth/router.js";
import { createExecuteRouter } from "./pillars/execute/router.js";
import { createWalletRouter } from "./pillars/wallet/routes.js";
import { createInventoryRouter } from "./pillars/inventory/routes.js";
import { createDashboardRouter } from "./dashboard/routes.js";
import { createShadowRouter } from "./pillars/shadow/routes.js";
import { chaosMiddleware } from "./pillars/chaos/middleware.js";
import type { ChaosConfig, ChaosMode } from "./pillars/chaos/chaos.js";
import { WalletLedger } from "./pillars/wallet/ledger.js";
import { InventoryStore } from "./pillars/inventory/store.js";
import { loadScenario } from "./config.js";

export interface ServerConfig {
  port: number;
  baseUrl?: string;
  logLevel?: LogLevel;
  tokenTtlSeconds?: number;
  chaosDelayMs?: number;
  chaosFailMode?: ChaosMode | null;
  /** Starting wallet balance for each agent. Default: 100. */
  walletStartingBalance?: number;
  /** Path to the inventory seed JSON. Default: scenarios/mock-inventory.json. */
  inventorySeedPath?: string;
}

export interface ServerHandle {
  app: Express;
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
  ledger: WalletLedger;
  inventory: InventoryStore;
  baseUrl: string;
  executeUrl: string;
  chaosConfig: ChaosConfig;
}

export function createServer(config: ServerConfig): ServerHandle {
  const baseUrl = config.baseUrl ?? `http://localhost:${config.port}`;
  const executeUrl = `${baseUrl}/capability/execute`;
  const logger = createLogger(config.logLevel ?? "info");

  const registry = new AgentRegistry();
  const audit = new AuditStore();
  const scenario = loadScenario();
  const ledger = new WalletLedger({ startingBalance: config.walletStartingBalance });
  const inventory = new InventoryStore(config.inventorySeedPath);
  const chaosConfig: ChaosConfig = {
    delayMs: config.chaosDelayMs ?? 0,
    failMode: config.chaosFailMode ?? null,
  };

  const app = express();

  app.use(express.json());
  app.use(chaosMiddleware({ config: chaosConfig, audit, logger }));

  app.use((req: Request, _res: Response, next: NextFunction) => {
    logger.debug("request", { method: req.method, path: req.path });
    next();
  });

  // Pillar 1: handshake
  app.use(createAuthRouter({
    registry,
    audit,
    logger,
    issuer: baseUrl,
    executeUrl,
    ttlSeconds: config.tokenTtlSeconds,
  }));

  // Pillar 2: execute (now with stores wired in)
  app.use(createExecuteRouter({
    audit,
    logger,
    executeUrl,
    ledger,
    inventory,
  }));

  // Pillar 3: wallet + inventory direct routes
  app.use(createWalletRouter({ ledger, audit, logger, executeUrl }));
  app.use(createInventoryRouter({ inventory, audit, logger, executeUrl }));
  // Dashboard: audit trail UI + JSON endpoints
  app.use(createDashboardRouter({ audit }));
  // Pillar 4: Shadow Sandbox (mock-shop + interception)
  app.use(createShadowRouter({ audit, logger, scenario }));

  app.get("/", (_req: Request, res: Response) => {
    res.status(200).json({
      name: "mock-agent-server",
      version: "0.1.0",
      baseUrl,
      executeUrl,
      endpoints: [
        "POST /api/agent/register",
        "POST /api/agent/challenge",
        "POST /api/agent/token",
        "GET  /api/agent/capabilities",
        "POST /capability/execute",
        "GET  /capability/list",
        "GET  /api/wallet/balance",
        "POST /api/wallet/transfer",
        "GET  /api/inventory",
        "POST /api/inventory/book",
        "GET  /dashboard",
        "GET  /api/dashboard/events",
        "GET  /api/dashboard/rules",
        "GET  /mock-shop",
        "GET  /mock-booking",
        "GET  /mock-wallet",
        "GET  /mock-services",
        "POST /sandbox/intercept",
      ],
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : "unknown error";
    logger.error("unhandled error", { message });
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: "invalid_json", message: "Request body is not valid JSON." });
      return;
    }
    res.status(500).json({ error: "internal_error", message });
  });

  return { app, registry, audit, logger, ledger, inventory, baseUrl, executeUrl, chaosConfig };
}