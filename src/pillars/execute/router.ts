// src/pillars/execute/router.ts

import { Router } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import type { Logger } from "../../shared/logger.js";
import { executeHandler } from "./execute.js";
import { getCapabilities } from "../auth/capabilities.js";
import type { WalletLedger } from "../wallet/ledger.js";
import type { InventoryStore } from "../inventory/store.js";

/**
 * Build the execute router.
 *
 * Registers:
 *   POST /capability/execute   — the endpoint that runs a capability
 *   GET  /capability/list      — list capabilities (stub for v1)
 *
 * CRITICAL: the path "/capability/execute" here must match the
 * `executeUrl` computed in server.ts (${baseUrl}/capability/execute)
 * EXACTLY. That string is minted into every token's `aud` claim, and
 * executeHandler verifies the incoming token's `aud` against it. A
 * mismatch means every execute call fails with 401
 * "invalid token audience" — loudly, which is by design, but avoidable.
 *
 * `executeUrl` is passed in (not recomputed) so there is ONE source of
 * truth: server.ts computes it, passes it to both token minting and
 * here. If they ever disagree, this comment is the reminder.
 */
export function createExecuteRouter(deps: {
  audit: AuditStore;
  logger: Logger;
  executeUrl: string;
  ledger: WalletLedger; 
  inventory: InventoryStore;
}): Router {
  const router = Router();

  router.post(
    "/capability/execute",
    executeHandler({
      audit: deps.audit,
      logger: deps.logger,
      executeUrl: deps.executeUrl,
      ledger: deps.ledger,      
      inventory: deps.inventory, 
    }),
  );

  // GET /capability/list — stub for v1.
  // The Better Auth docs mention a capability listing endpoint for
  // authenticated callers (distinct from the public discovery endpoint
  // at /api/agent/capabilities). For v1 this returns the same menu
  // from getCapabilities(); a real implementation might filter by the
  // caller's token. The route exists so agents that probe it don't 404.
  router.get("/capability/list", (_req, res) => {
    res.status(200).json({ capabilities: getCapabilities() });
  });

  return router;
}