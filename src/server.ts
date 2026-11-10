// src/server.ts

import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { AgentRegistry } from "./pillars/auth/register.js";
import { AuditStore } from "./shared/audit/store.js";
import { createLogger, type LogLevel, type Logger } from "./shared/logger.js";
import { createAuthRouter } from "./pillars/auth/router.js";

/**
 * Server configuration, assembled by the CLI (index.ts) from flags
 * and defaults. Kept as a plain object so createServer() is a pure
 * function of its input — testable without touching process.env or
 * argv.
 */
export interface ServerConfig {
  /** Port to listen on. */
  port: number;
  /** Absolute base URL, e.g. http://localhost:8080. Derived from port if omitted. */
  baseUrl?: string;
  /** Log level for the terminal logger. Default: "info". */
  logLevel?: LogLevel;
  /** Token TTL in seconds. Default: 3600. */
  tokenTtlSeconds?: number;
}

/**
 * The full server handle returned by createServer(). Holds the
 * Express app and the instances it owns, so tests and index.ts can
 * reach the registry/audit store without globals.
 */
export interface ServerHandle {
  app: Express;
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
  /** The resolved base URL (config.baseUrl ?? derived from port). */
  baseUrl: string;
  /** The absolute URL of /capability/execute (the token `aud`). */
  executeUrl: string;
}

/**
 * Build the Express app and all its dependencies. Does NOT listen —
 * the caller (index.ts, or a test) decides when and where to bind.
 */
export function createServer(config: ServerConfig): ServerHandle {
  const baseUrl = config.baseUrl ?? `http://localhost:${config.port}`;
  const executeUrl = `${baseUrl}/capability/execute`;
  const logger = createLogger(config.logLevel ?? "info");

  const registry = new AgentRegistry();
  const audit = new AuditStore();

  const app = express();

  // Parse JSON bodies on every request. A malformed body throws a
  // SyntaxError that our error handler below turns into a 400.
  app.use(express.json());

  // Request logger: one line per incoming request at debug level.
  // Kept at debug so the default "info" output isn't noisy — the
  // pillar handlers log the interesting events themselves.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    logger.debug("request", { method: req.method, path: req.path });
    next();
  });

  // Mount the Agent Auth router (Pillar 1).
  app.use(createAuthRouter({
    registry,
    audit,
    logger,
    issuer: baseUrl,
    executeUrl,
    ttlSeconds: config.tokenTtlSeconds,
  }));

  // Root route: a tiny banner so `curl http://localhost:PORT/` returns
  // something human-readable rather than a bare 404.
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
      ],
    });
  });

  // Global error handler. Must be the last middleware and must have
  // four parameters (err, req, res, next) for Express to recognize it.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : "unknown error";
    logger.error("unhandled error", { message });

    // Body-parser JSON syntax errors land here.
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: "invalid_json", message: "Request body is not valid JSON." });
      return;
    }

    res.status(500).json({ error: "internal_error", message });
  });

  return { app, registry, audit, logger, baseUrl, executeUrl };
}