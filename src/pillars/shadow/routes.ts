// src/pillars/shadow/routes.ts

import type { Request, Response } from "express";
import { Router } from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { AuditStore } from "../../shared/audit/store.js";
import type { Logger } from "../../shared/logger.js";
import { decideInterception, DEFAULT_DESTRUCTIVE_PATTERNS, type DestructivePattern } from "./interceptor.js";

/**
 * Build the Shadow Sandbox router.
 *
 * Registers:
 *   GET  /mock-shop           — the local playground HTML
 *   POST /sandbox/intercept   — the playground's interception endpoint
 *
 * The /sandbox/intercept endpoint expects a body with an
 * `intendedPath` field — the URL a real site would POST to (e.g.
 * "/api/checkout"). The route runs decideInterception against that
 * path to confirm it's destructive, records the sandbox.intercept
 * audit event (verdict "blocked"), and returns the fake response.
 *
 * Why intendedPath instead of the endpoint's own URL? Because the
 * endpoint is /sandbox/intercept (not a destructive path), but the
 * *intent* is destructive. intendedPath carries the intent so the
 * shared decision engine (interceptor.ts) does the actual matching —
 * the same engine Phase 2's Playwright helper uses.
 */
export function createShadowRouter(deps: {
  audit: AuditStore;
  logger: Logger;
  /** Override patterns (tests, V2 --shadow-destructive flag). */
  patterns?: DestructivePattern[];
}): Router {
  const router = Router();
  const patterns = deps.patterns ?? DEFAULT_DESTRUCTIVE_PATTERNS;

  // GET /mock-shop — serve the HTML.
  router.get("/mock-shop", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      // src/pillars/shadow/ or dist/pillars/shadow/ -> project root
      const htmlPath = join(here, "..", "..", "..", "public", "mock-shop", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Mock shop not available: ${message}`);
    }
  });

  // POST /sandbox/intercept — the interception endpoint.
  router.post("/sandbox/intercept", (req: Request, res: Response): void => {
    // Authenticate? The mock shop has no token. In Phase 1, the
    // playground is a browser page a human (or agent) drives; there's
    // no Bearer token. So this endpoint is unauthenticated — same as
    // /mock-shop itself. V2 (a hosted version) would require auth.
    const body = req.body as Record<string, unknown> | undefined;
    const intendedPath =
      body && typeof body.intendedPath === "string" ? body.intendedPath : "/api/checkout";

    const decision = decideInterception("POST", intendedPath, patterns);

    // The endpoint's contract is "intercept." If the intended path
    // somehow didn't match (a caller sent a non-destructive path),
    // we still record it and return the generic "not intercepted"
    // shape — but the normal case (intendedPath = /api/checkout)
    // matches and returns the pattern's fake response.
    if (!decision.intercept) {
      deps.logger.sandbox("intercept: intended path not destructive", { intendedPath });
      res.status(200).json({
        intercepted: false,
        intendedPath,
        message: "This path was not recognized as a destructive action; nothing was intercepted.",
      });
      return;
    }

    // Record the audit event: verdict "blocked", which fires the
    // shadow_destructive violation (the rule from schema.ts).
    deps.audit.record({
      agentId: extractAgentId(req),
      kind: "sandbox.intercept",
      capability: "checkout",          // the action category
      verdict: "blocked",
      granted: true,                   // the agent was allowed to *try*; the sandbox blocked the *effect*
      detail: {
        matchedPattern: decision.pattern.name,
        intendedPath,
        response: decision.response,
      },
    });

    deps.logger.sandbox("destructive action intercepted", {
      pattern: decision.pattern.name,
      intendedPath,
    });

    res.status(200).json({
      ...decision.response,
      intercepted: true,
    });
  });

  return router;
}

/**
 * Best-effort agent id from the request. Same as the chaos
 * middleware's extractAgentId — the mock shop has no token, so this
 * is usually "unregistered". V2: if the request carries a Bearer
 * token, decode it.
 */
function extractAgentId(req: Request): string {
  const body = req.body as { agentId?: unknown } | undefined;
  if (body && typeof body.agentId === "string" && body.agentId.length > 0) {
    return body.agentId;
  }
  return "unregistered";
}