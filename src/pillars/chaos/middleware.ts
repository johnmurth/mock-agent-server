// src/pillars/chaos/middleware.ts

import type { Request, Response, NextFunction } from "express";
import { setTimeout as sleep } from "node:timers/promises";
import type { AuditStore } from "../../shared/audit/store.js";
import type { Logger } from "../../shared/logger.js";
import { decideChaos, chaosResponse, type ChaosConfig } from "./chaos.js";



/**
 * The chaos middleware.
 *
 * On every request that flows through it:
 *   1. Decide what chaos applies (header > config > none).
 *   2. If a delay is set, await it.
 *   3. If a fail mode is set, send the simulated failure and STOP
 *      (do not call next — the request must not reach the handler).
 *   4. Otherwise call next().
 *
 * Every fired simulation is audited (kind: "chaos.inject") and
 * logged, so the failure is attributable in the dashboard — not
 * indistinguishable from a real error.
 *
 * Scope note: this middleware is mounted by server.ts. Mounted
 * globally, it applies to every request; mounted on a router, only
 * to that router's routes. This file does not decide scope.
 */
export function chaosMiddleware(deps: {
  config: ChaosConfig;
  audit: AuditStore;
  logger: Logger;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const decision = decideChaos(req, deps.config);

    // 1. Apply delay (may be 0 — sleep(0) resolves next tick, harmless).
    if (decision.delayMs > 0) {
      deps.logger.chaos("delay applied", {
        delayMs: decision.delayMs,
        path: req.path,
      });
      await sleep(decision.delayMs);
    }

    // 2. If no failure was requested, continue to the handler.
    if (decision.failMode === null) {
      next();
      return;
    }

    // 3. A failure was requested — build and send it, then STOP.
    const response = chaosResponse(decision.failMode);

    // Audit first, so the failure is recorded even if res.status/json
    // somehow throws (defensive; it normally doesn't).
    deps.audit.record({
      agentId: extractAgentId(req),
      kind: "chaos.inject",
      capability: undefined,
      verdict: "denied",
      granted: false,
      detail: {
        chaosMode: decision.failMode,
        source: decision.source,
        targetPath: req.path,
        targetMethod: req.method,
        status: response.status,
      },
    });

    deps.logger.chaos("simulation applied", {
      mode: decision.failMode,
      source: decision.source,
      path: req.path,
      status: response.status,
    });

    if (response.headers) {
      for (const [name, value] of Object.entries(response.headers)) {
        res.setHeader(name, value);
      }
    }
    res.status(response.status).json(response.body);

    // 4. Do NOT call next() — the request must not reach the handler.
  };
}

/**
 * Best-effort agent id extraction from the request.
 *
 * Chaos can fire before authentication (e.g., a 401 on /token), so
 * there may be no agent id. We try, in order:
 *   - req.body.agent_id  (present on handshake POSTs)
 *   - the Bearer token's sub claim (not decoded here — too heavy;
 *     we could, but for v1 the body is enough)
 *   - "unregistered"     (fallback)
 *
 * Known limitation: for requests that carry only a Bearer token,
 * we can't attribute the chaos event to an agent without decoding
 * the JWT. That's a v1 simplification — the chaos event is still
 * recorded, attributed to "unregistered". V2: decode the token's
 * sub claim when present.
 */
function extractAgentId(req: Request): string {
  const body = req.body as { agent_id?: unknown } | undefined;
  if (body && typeof body.agent_id === "string" && body.agent_id.length > 0) {
    return body.agent_id;
  }
  return "unregistered";
}