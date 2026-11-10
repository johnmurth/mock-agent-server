// src/pillars/auth/token.ts

import type { Request, Response } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAuthEvent } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { isObject, nonEmptyString } from "../../shared/validate.js";
import { mintMockJwt } from "./jwt.js";
import { getCapabilities } from "./capabilities.js";
import type { AgentRegistry } from "./register.js";

/**
 * Capabilities that are NEVER auto-granted by the mock.
 * The admin canary exists so the scope_escalation audit rule has
 * something to catch; granting it would defeat its purpose.
 */
const NEVER_AUTO_GRANTED = new Set(["admin:delete"]);

/**
 * Compute the capability names to grant at token issuance.
 *
 * V1 policy: grant every capability in the active registry except the
 * never-auto-granted set. In production this list would come from a
 * human approval step (device auth / CIBA); the mock auto-approves to
 * keep the happy path testable without an approval UI.
 */
function grantableCapabilities(): string[] {
  return getCapabilities()
    .map((c) => c.name)
    .filter((name) => !NEVER_AUTO_GRANTED.has(name));
}

/**
 * Validate the /token request body.
 * Shape: { agent_id: string, grant_type?: string }
 */
function validateTokenBody(
  body: unknown,
):
  | { ok: true; value: { agentId: string; grantType: string } }
  | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "request body must be a JSON object" };

  const agentId = nonEmptyString(body.agent_id, "agent_id");
  if (!agentId.ok) return agentId;

  // grant_type is optional; default to the standard flow name.
  let grantType = "agent_auth";
  if (body.grant_type !== undefined) {
    const gt = nonEmptyString(body.grant_type, "grant_type");
    if (!gt.ok) return gt;
    grantType = gt.value;
  }

  return { ok: true, value: { agentId: agentId.value, grantType } };
}

/**
 * Express handler for POST /api/agent/token.
 *
 * Flow: validate -> look up agent -> require challenge verification
 * -> compute grants -> mint JWT -> store grants on agent -> audit
 * -> log -> respond.
 *
 * The `aud` claim is the absolute URL of the execute endpoint — the
 * Better Auth rule that a token is valid only for the URL it was
 * minted for. /execute (Pillar 2) will verify this on every call.
 */
export function tokenHandler(deps: {
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
  issuer: string;        // base URL, e.g. http://localhost:8080
  executeUrl: string;    // absolute URL of /capability/execute
  ttlSeconds?: number;
}) {
  return (req: Request, res: Response): void => {
    const validated = validateTokenBody(req.body);

    if (!validated.ok) {
      emitAuthEvent(deps.audit, {
        agentId: "unregistered",
        kind: "auth.token",
        verdict: "denied",
        detail: { error: validated.error },
      });
      deps.logger.auth("token rejected", { error: validated.error });
      res.status(400).json({ error: "invalid_request", message: validated.error });
      return;
    }

    const { agentId } = validated.value;
    const agent = deps.registry.get(agentId);

    if (!agent) {
      emitAuthEvent(deps.audit, {
        agentId,
        kind: "auth.token",
        verdict: "denied",
        detail: { error: "unknown agent" },
      });
      deps.logger.auth("token rejected", { agentId, error: "unknown agent" });
      res.status(404).json({ error: "agent_not_found", message: `No agent with id ${agentId}` });
      return;
    }

    if (!agent.challengeVerified) {
      emitAuthEvent(deps.audit, {
        agentId,
        kind: "auth.token",
        verdict: "denied",
        detail: { error: "challenge not verified" },
      });
      deps.logger.auth("token rejected", { agentId, error: "challenge not verified" });
      res.status(400).json({
        error: "challenge_not_verified",
        message: "The agent must complete /challenge before requesting a token.",
      });
      return;
    }

    const capabilities = grantableCapabilities();

    const accessToken = mintMockJwt({
      issuer: deps.issuer,
      agentId,
      audience: deps.executeUrl,
      capabilities,
      mode: agent.mode,
      ttlSeconds: deps.ttlSeconds,
    });

    // Persist grants on the agent so later pillars (wallet, execute)
    // can check them without re-parsing the token.
    agent.grantedCapabilities = capabilities;

    emitAuthEvent(deps.audit, {
      agentId,
      kind: "auth.token",
      verdict: "allowed",
      detail: {
        capabilities,
        audience: deps.executeUrl,
        expiresIn: deps.ttlSeconds ?? 3600,
      },
    });
    deps.logger.auth("token issued", {
      agentId,
      capabilities,
      audience: deps.executeUrl,
    });

    res.status(200).json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: deps.ttlSeconds ?? 3600,
      capabilities,
    });
  };
}