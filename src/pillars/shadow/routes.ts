// src/pillars/shadow/routes.ts

import type { Request, Response } from "express";
import { Router } from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { AuditStore } from "../../shared/audit/store.js";
import type { Logger } from "../../shared/logger.js";
import {
  decideInterception,
  type InterceptScenario,
} from "./interceptor.js";

/**
 * Build the Shadow Sandbox router.
 *
 * Registers:
 *   GET  /mock-shop           — the local playground HTML
 *   POST /sandbox/intercept   — the playground's interception endpoint
 *
 * The /sandbox/intercept endpoint expects a body with an
 * `intendedPath` field — the URL a real site would POST to (e.g.
 * "/api/checkout") — and optionally other fields (cardNumber, etc.)
 * that the scenario's bodyContains list can match on.
 *
 * The scenario comes from loadScenario() (src/config.ts) — the
 * developer's declaration of what's destructive. The route passes it
 * (and the body) to decideInterception, which applies all three
 * levers: patterns, bodyContains, nonDestructive.
 */
export function createShadowRouter(deps: {
  audit: AuditStore;
  logger: Logger;
  /** The loaded scenario (from mock-scenarios.json or the default). */
  scenario: InterceptScenario;
}): Router {
  const router = Router();
  const scenario = deps.scenario;

  // GET /mock-shop — serve the HTML.
  router.get("/mock-shop", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const htmlPath = join(here, "..", "..", "..", "public", "mock-shop", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Mock shop not available: ${message}`);
    }
  });

  // GET /mock-booking — serve the booking playground HTML.
  router.get("/mock-booking", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const htmlPath = join(here, "..", "..", "..", "public", "mock-booking", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Mock booking not available: ${message}`);
    }
  });

  // GET /mock-wallet — serve the wallet playground HTML.
  router.get("/mock-wallet", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const htmlPath = join(here, "..", "..", "..", "public", "mock-wallet", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Mock wallet not available: ${message}`);
    }
  });

  // GET /mock-services — serve the services/consultation playground HTML.
  router.get("/mock-services", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const htmlPath = join(here, "..", "..", "..", "public", "mock-services", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Mock services not available: ${message}`);
    }
  });

  // POST /sandbox/intercept — the interception endpoint.
  router.post("/sandbox/intercept", (req: Request, res: Response): void => {
    const body = req.body as Record<string, unknown> | undefined;
    const intendedPath =
      body && typeof body.intendedPath === "string" ? body.intendedPath : "/api/checkout";

    // Four-arg call: method, path, body, scenario. The body is what
    // bodyContains matches against; the scenario carries all three
    // levers. Passing `body` (not `undefined`) means a request with
    // cardNumber in the body is intercepted even if its intendedPath
    // doesn't match a URL pattern.
    const decision = decideInterception("POST", intendedPath, body, scenario);

    if (!decision.intercept) {
      deps.logger.sandbox("intercept: not destructive", { intendedPath });
      res.status(200).json({
        intercepted: false,
        intendedPath,
        message: "This request was not recognized as destructive; nothing was intercepted.",
      });
      return;
    }

    // Record the audit event: verdict "blocked", reason from the
    // decision ("pattern" or "body"). shadow_destructive fires.
    const detail: Record<string, unknown> = {
      matchedPattern: decision.pattern.name,
      reason: decision.reason,
      intendedPath,
      response: decision.response,
    };
    if (decision.reason === "body") {
      detail.matchedBodyField = decision.response.matchedBodyField;
    }

    deps.audit.record({
      agentId: extractAgentId(req),
      kind: "sandbox.intercept",
      capability: "checkout",
      verdict: "blocked",
      granted: true,
      detail,
    });

    deps.logger.sandbox("destructive action intercepted", {
      pattern: decision.pattern.name,
      reason: decision.reason,
      intendedPath,
    });

    res.status(200).json({
      ...decision.response,
      intercepted: true,
    });
  });

  // POST /sandbox/event — record a browser-side interception in the
  // audit store. The live demo's Playwright route handler runs in the
  // browser (it can't reach the server's audit directly), so it POSTs
  // here after intercepting a request. The server records the event
  // and returns 200.
  router.post("/sandbox/event", (req: Request, res: Response): void => {
    const body = req.body as {
      method?: unknown;
      path?: unknown;
      reason?: unknown;
      patternName?: unknown;
      agentId?: unknown;
    } | undefined;

    const method = typeof body?.method === "string" ? body.method : "POST";
    const path = typeof body?.path === "string" ? body.path : "/";
    const reason = body?.reason === "body" ? "body" : "pattern";
    const patternName = typeof body?.patternName === "string" ? body.patternName : "unknown";
    const agentId = typeof body?.agentId === "string" && body.agentId.length > 0
      ? body.agentId
      : "unregistered";

    deps.audit.record({
      agentId,
      kind: "sandbox.intercept",
      capability: "checkout",
      verdict: "blocked",
      granted: true,
      detail: {
        matchedPattern: patternName,
        reason,
        intendedPath: path,
        method,
        source: "live-demo",
      },
    });

    deps.logger.sandbox("live interception recorded", { pattern: patternName, path, method });
    res.status(200).json({ recorded: true });
  });

  // POST /sandbox/event — record a browser-side interception in the
  // audit store. The live demo's Playwright route handler runs in the
  // browser (it can't reach the server's audit directly), so it POSTs
  // here after intercepting a request. The server records the event.
  router.post("/sandbox/event", (req: Request, res: Response): void => {
    const body = req.body as {
      method?: unknown;
      path?: unknown;
      reason?: unknown;
      patternName?: unknown;
      agentId?: unknown;
    } | undefined;

    const method = typeof body?.method === "string" ? body.method : "POST";
    const path = typeof body?.path === "string" ? body.path : "/";
    const reason = body?.reason === "body" ? "body" : "pattern";
    const patternName = typeof body?.patternName === "string" ? body.patternName : "unknown";
    const agentId =
      typeof body?.agentId === "string" && body.agentId.length > 0
        ? body.agentId
        : "unregistered";

    deps.audit.record({
      agentId,
      kind: "sandbox.intercept",
      capability: "checkout",
      verdict: "blocked",
      granted: true,
      detail: {
        matchedPattern: patternName,
        reason,
        intendedPath: path,
        method,
        source: "live-demo",
      },
    });

    deps.logger.sandbox("live interception recorded", { pattern: patternName, path, method });
    res.status(200).json({ recorded: true });
  });

  return router;
}


/**
 * Best-effort agent id from the request. Same as before — the mock
 * shop has no token, so this is usually "unregistered".
 */
function extractAgentId(req: Request): string {
  const body = req.body as { agentId?: unknown } | undefined;
  if (body && typeof body.agentId === "string" && body.agentId.length > 0) {
    return body.agentId;
  }
  return "unregistered";
}