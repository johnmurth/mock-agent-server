// src/pillars/auth/router.ts

import { Router } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import type { Logger } from "../../shared/logger.js";
import type { AgentRegistry } from "./register.js";
import { registerHandler } from "./register.js";
import { challengeHandler } from "./challenge.js";
import { tokenHandler } from "./token.js";
import { capabilitiesHandler } from "./capabilities-endpoint.js";
import { discoveryHandler } from "./discovery.js";

/**
 * Build the Agent Auth router.
 *
 * Maps the four Pillar 1 handlers to their spec paths:
 *   POST /api/agent/register
 *   POST /api/agent/challenge
 *   POST /api/agent/token
 *   GET  /api/agent/capabilities
 *
 * The paths match the Better Auth Agent Auth spec exactly. They are
 * wire contract — an agent library hard-codes these strings, so a typo
 * here breaks every client. (The /execute and capability-list paths
 * live in Pillar 2, not here.)
 *
 * `executeUrl` is the absolute URL of /capability/execute, minted into
 * the token's `aud` claim. It's passed here because the token handler
 * needs it; the server (server.ts) is what computes it from the
 * configured port.
 */
export function createAuthRouter(deps: {
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
  issuer: string;
  executeUrl: string;
  ttlSeconds?: number;
}): Router {
  const router = Router();

  router.post(
    "/api/agent/register",
    registerHandler({
      registry: deps.registry,
      audit: deps.audit,
      logger: deps.logger,
    }),
  );

  router.post(
    "/api/agent/challenge",
    challengeHandler({
      registry: deps.registry,
      audit: deps.audit,
      logger: deps.logger,
    }),
  );

  router.post(
    "/api/agent/token",
    tokenHandler({
      registry: deps.registry,
      audit: deps.audit,
      logger: deps.logger,
      issuer: deps.issuer,
      executeUrl: deps.executeUrl,
      ttlSeconds: deps.ttlSeconds,
    }),
  );

  router.get(
    "/api/agent/capabilities",
    capabilitiesHandler({
      audit: deps.audit,
      logger: deps.logger,
    }),
  );

  // GET /.well-known/agent-configuration — the provider discovery
  // document. The Agent Auth SDK fetches this to find the endpoints.
  router.get(
    "/.well-known/agent-configuration",
    discoveryHandler({ issuer: deps.issuer, executeUrl: deps.executeUrl }),
  );

  return router;
}