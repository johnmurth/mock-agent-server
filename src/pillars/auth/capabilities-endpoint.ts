// src/pillars/auth/capabilities-endpoint.ts

import type { Request, Response } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAuthEvent } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { getCapabilities } from "./capabilities.js";

/**
 * Sentinel agent id for discovery requests. No agent is identified
 * yet (discovery is the step *before* registration), but we still
 * record the event so the audit timeline shows the full handshake
 * sequence rather than starting abruptly at /register.
 */
const ANONYMOUS_AGENT_ID = "anonymous";

/**
 * Express handler for GET /api/agent/capabilities.
 *
 * Public endpoint — no auth required. Returns the active capability
 * registry (post-scenario-merge) so agents can discover what this
 * server offers before registering.
 *
 * Reads through getCapabilities() — the merged accessor — NOT the
 * DEFAULT_CAPABILITIES constant. This is the accessor discipline:
 * scenario-added capabilities must appear in discovery, or a
 * developer's custom capability would be invisible to agents.
 */
export function capabilitiesHandler(deps: {
  audit: AuditStore;
  logger: Logger;
}) {
  return (_req: Request, res: Response): void => {
    const capabilities = getCapabilities();

    emitAuthEvent(deps.audit, {
      agentId: ANONYMOUS_AGENT_ID,
      kind: "auth.capabilities",
      verdict: "allowed",
      detail: { count: capabilities.length, names: capabilities.map((c) => c.name) },
    });
    deps.logger.auth("capabilities listed", {
      count: capabilities.length,
      names: capabilities.map((c) => c.name),
    });

    res.status(200).json({
      // The spec's discovery shape: an array of capability objects,
      // each with name / description / optional inputSchema.
      capabilities,
    });
  };
}