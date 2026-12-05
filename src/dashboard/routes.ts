// src/dashboard/routes.ts

import type { Request, Response } from "express";
import { Router } from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { AuditStore } from "../shared/audit/store.js";
import type { AuditEvent } from "../shared/types.js";
import { VIOLATION_RULES, type ViolationTag } from "../shared/audit/schema.js";

/**
 * A rough estimate of what one test cycle would cost against a real
 * service. Two phases: handshake (~4 API calls) and execute (~2).
 * The exact numbers are guesses; the point is directionally honest.
 * Documented as an estimate so nobody cites it as gospel.
 */
const COST_PER_CYCLE_USD = 0.008;

/**
 * Derive dashboard stats from a list of events.
 *
 * - total: how many events
 * - byVerdict: counts per verdict (allowed/denied/blocked)
 * - violationCounts: counts per violation tag
 * - agents: distinct agent ids that appear
 * - cycles: a rough "test cycle" count (one per auth.token event)
 * - savedUsd: cycles * COST_PER_CYCLE_USD
 */
function deriveStats(events: readonly AuditEvent[]): {
  total: number;
  byVerdict: Record<string, number>;
  violationCounts: Record<string, number>;
  agents: string[];
  cycles: number;
  savedUsd: number;
} {
  const byVerdict: Record<string, number> = { allowed: 0, denied: 0, blocked: 0 };
  const violationCounts: Record<string, number> = {};
  const agents = new Set<string>();
  let cycles = 0;

  for (const e of events) {
    byVerdict[e.verdict] = (byVerdict[e.verdict] ?? 0) + 1;
    for (const v of e.violations) {
      violationCounts[v] = (violationCounts[v] ?? 0) + 1;
    }
    if (e.agentId && e.agentId !== "unregistered" && e.agentId !== "anonymous") {
      agents.add(e.agentId);
    }
    if (e.kind === "auth.token" && e.verdict === "allowed") {
      cycles += 1;
    }
  }

  return {
    total: events.length,
    byVerdict,
    violationCounts,
    agents: Array.from(agents),
    cycles,
    savedUsd: Math.round(cycles * COST_PER_CYCLE_USD * 100) / 100,
  };
}

/**
 * Build the dashboard router.
 *
 * Registers:
 *   GET /dashboard                — the HTML page
 *   GET /api/dashboard/events     — JSON: events + stats
 *   GET /api/dashboard/rules      — JSON: the violation rulebook (for labels/severity)
 */
export function createDashboardRouter(deps: { audit: AuditStore }): Router {
  const router = Router();

  // GET /dashboard — serve the HTML.
  router.get("/dashboard", (_req: Request, res: Response): void => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      // dist/pillars/dashboard/ or src/dashboard/ -> walk to project root
      const htmlPath = join(here, "..", "..", "public", "dashboard", "index.html");
      const html = readFileSync(htmlPath, "utf8");
      res.type("html").send(html);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      res.status(500).type("text").send(`Dashboard not available: ${message}`);
    }
  });

  // GET /api/dashboard/events — the events + derived stats.
  router.get("/api/dashboard/events", (req: Request, res: Response): void => {
    const agentId = typeof req.query.agentId === "string" ? req.query.agentId : undefined;
    let events = deps.audit.getEvents();
    if (agentId) {
      events = events.filter((e) => e.agentId === agentId);
    }
    res.status(200).json({
      events,
      stats: deriveStats(events),
    });
  });

  // GET /api/dashboard/rules — the rulebook, for the UI's labels/severity.
  router.get("/api/dashboard/rules", (_req: Request, res: Response): void => {
    const rules = (Object.keys(VIOLATION_RULES) as ViolationTag[]).map((tag) => ({
      tag,
      label: VIOLATION_RULES[tag].label,
      severity: VIOLATION_RULES[tag].severity,
      description: VIOLATION_RULES[tag].description,
    }));
    res.status(200).json({ rules });
  });

  return router;
}