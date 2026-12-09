// src/pillars/auth/register.ts

import { nanoid } from "nanoid";
import type { Request, Response } from "express";
import type { AgentIdentity, AgentMode } from "../../shared/types.js";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAuthEvent } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { isObject, nonEmptyString, oneOf, type Validated } from "../../shared/validate.js";
import { decodeMockJwt } from "./jwt.js";

/**
 * Extract the agent's public key from a Host JWT in the
 * Authorization header. The SDK sends the key as a claim
 * (`agent_public_key`, a JWK). Returns null if there's no
 * Bearer token or the payload doesn't carry a key.
 */
function publicKeyFromHostJwt(req: Request): string | null {
  const header = req.header("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  try {
    const parts = match[1].split(".");
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
    const key = payload.agent_public_key;
    if (typeof key === "string" && key.length > 0) return key;
    if (key && typeof key === "object") return JSON.stringify(key);
    return null;
  } catch {
    return null;
  }
}

/**
 * An agent plus its outstanding challenge. Stored in memory for the
 * lifetime of the server process. The `challenge` is the nonce the
 * agent must sign at /challenge to prove key possession.
 */
export interface RegisteredAgent extends AgentIdentity {
  challenge: string;
  challengeVerified: boolean; 
}

/**
 * The in-memory agent registry.
 *
 * One instance per server run, created in server.ts and passed in.
 * Mirrors the "agent" table in a production Better Auth deployment.
 * Keys are agent ids; values are the full record plus the challenge.
 */
export class AgentRegistry {
  private agents = new Map<string, RegisteredAgent>();

  create(input: { name: string; mode: AgentMode }): RegisteredAgent {
    const agent: RegisteredAgent = {
      id: `agent_${nanoid(12)}`,
      name: input.name,
      mode: input.mode,
      registeredAt: new Date().toISOString(),
      grantedCapabilities: [],
      challenge: `challenge_${nanoid(24)}`,
      challengeVerified: false, 
    };
    this.agents.set(agent.id, agent);
    return agent;
  }

  get(agentId: string): RegisteredAgent | undefined {
    return this.agents.get(agentId);
  }

  clear(): void {
    this.agents.clear();
  }
}

/**
 * Validate the /register request body.
 *
 * Returns a normalized object on success, or an error string on
 * failure. Deliberately hand-rolled rather than pulling in a schema
 * library (zod, ajv) for v1: the shape is tiny and fixed, and adding
 * a validator dependency for four fields would be overkill. If the
 * request shapes grow (they won't much — the spec is stable), swap
 * this for zod without changing the handler.
 */
function validateRegisterBody(
  body: unknown,
  headerKey: string | null,
): { ok: true; value: { name: string; mode: AgentMode; publicKey: string } } | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "request body must be a JSON object" };
  const b = body as Record<string, unknown>;

  const name = nonEmptyString(b.name, "name");
  if (!name.ok) return name;

  const mode = oneOf(b.mode, ["delegated", "autonomous"] as const, "mode");
  if (!mode.ok) return mode;

  const publicKey = headerKey ?? (nonEmptyString(b.publicKey, "publicKey") as { ok: true; value: string } | { ok: false; error: string });
  if (typeof publicKey === "object" && !publicKey.ok) return publicKey;

  return {
    ok: true,
    value: {
      name: name.value,
      mode: mode.value,
      publicKey: typeof publicKey === "string" ? publicKey : publicKey.value,
    },
  };
}

/**
 * Express handler for POST /api/agent/register.
 *
 * Flow: validate -> create agent -> record audit -> log -> respond.
 * On any failure the audit event is still recorded (verdict denied)
 * so the dashboard shows malformed attempts, not just successes.
 */
export function registerHandler(deps: {
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
}) {
  return (req: Request, res: Response): void => {
    const hostJwtPublicKey = publicKeyFromHostJwt(req);
    const validated = validateRegisterBody(req.body, hostJwtPublicKey);

    if (!validated.ok) {
      // We don't have an agent id yet (registration failed), so the
      // audit event uses a synthetic id. This is the one place where
      // agentId is not a real registered agent — deliberate, and
      // documented, so the dashboard can label it "unregistered".
      emitAuthEvent(deps.audit, {
        agentId: "unregistered",
        kind: "auth.register",
        verdict: "denied",
        detail: { error: validated.error, body: req.body },
      });
      deps.logger.auth("registration rejected", { error: validated.error });
      res.status(400).json({ error: "invalid_request", message: validated.error });
      return;
    }

    const agent = deps.registry.create({
      name: validated.value.name,
      mode: validated.value.mode,
    });

    emitAuthEvent(deps.audit, {
      agentId: agent.id,
      kind: "auth.register",
      verdict: "allowed",
      detail: { name: agent.name, mode: agent.mode },
    });

    deps.logger.auth("agent registered", {
      agentId: agent.id,
      mode: agent.mode,
      name: agent.name,
    });

    const requestedCapabilities = Array.isArray((req.body as Record<string, unknown>).capabilities)
      ? ((req.body as Record<string, unknown>).capabilities as string[])
      : [];

    const responseBody = {
      agent_id: agent.id,
      challenge: agent.challenge,
      host_id: `host_${agent.id}`,
      status: "approved",
      agent_capability_grants: requestedCapabilities.map((name) => ({
        capability: name,
        status: "active",
      })),
    };
    res.status(200).json(responseBody);
  };
}