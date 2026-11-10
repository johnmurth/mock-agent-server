// src/pillars/auth/challenge.ts

import type { Request, Response } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAuthEvent } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { isObject, nonEmptyString } from "../../shared/validate.js";
import type { AgentRegistry } from "./register.js";

/**
 * Validate the /challenge request body.
 * Shape: { agent_id: string, challenge: string, signature: string }
 *
 * Composes primitives from shared/validate.ts — no hand-rolled
 * string checks here; the primitives are shared across endpoints.
 */
function validateChallengeBody(
  body: unknown,
):
  | { ok: true; value: { agentId: string; challenge: string; signature: string } }
  | { ok: false; error: string } {
  if (!isObject(body)) return { ok: false, error: "request body must be a JSON object" };

  const agentId = nonEmptyString(body.agent_id, "agent_id");
  if (!agentId.ok) return agentId;

  const challenge = nonEmptyString(body.challenge, "challenge");
  if (!challenge.ok) return challenge;

  const signature = nonEmptyString(body.signature, "signature");
  if (!signature.ok) return signature;

  return {
    ok: true,
    value: {
      agentId: agentId.value,
      challenge: challenge.value,
      signature: signature.value,
    },
  };
}

/**
 * Express handler for POST /api/agent/challenge.
 *
 * Flow: validate shape -> look up agent -> confirm challenge matches
 * -> mark verified -> audit -> log -> respond.
 *
 * Honest limitation: the signature is NOT cryptographically verified
 * (the mock has no crypto). Any non-empty signature is accepted. What
 * IS checked: the agent exists, and the challenge matches the one
 * issued at registration — which catches the realistic agent bugs
 * (stale challenge, wrong agent) without pretending to do crypto.
 */
export function challengeHandler(deps: {
  registry: AgentRegistry;
  audit: AuditStore;
  logger: Logger;
}) {
  return (req: Request, res: Response): void => {
    const validated = validateChallengeBody(req.body);

    if (!validated.ok) {
      emitAuthEvent(deps.audit, {
        agentId: "unregistered",
        kind: "auth.challenge",
        verdict: "denied",
        detail: { error: validated.error },
      });
      deps.logger.auth("challenge rejected", { error: validated.error });
      res.status(400).json({ error: "invalid_request", message: validated.error });
      return;
    }

    const { agentId, challenge, signature } = validated.value;
    const agent = deps.registry.get(agentId);

    if (!agent) {
      emitAuthEvent(deps.audit, {
        agentId,
        kind: "auth.challenge",
        verdict: "denied",
        detail: { error: "unknown agent" },
      });
      deps.logger.auth("challenge rejected", { agentId, error: "unknown agent" });
      res.status(404).json({ error: "agent_not_found", message: `No agent with id ${agentId}` });
      return;
    }

    if (agent.challenge !== challenge) {
      emitAuthEvent(deps.audit, {
        agentId,
        kind: "auth.challenge",
        verdict: "denied",
        detail: { error: "challenge mismatch" },
      });
      deps.logger.auth("challenge rejected", { agentId, error: "challenge mismatch" });
      res.status(400).json({
        error: "challenge_mismatch",
        message: "The challenge does not match the one issued at registration.",
      });
      return;
    }

    // Signature accepted without cryptographic verification — mock.
    // Record the signature length so the dashboard shows *something*
    // about what the agent sent, without storing the signature itself.
    agent.challengeVerified = true;

    emitAuthEvent(deps.audit, {
      agentId,
      kind: "auth.challenge",
      verdict: "allowed",
      detail: { signatureLength: signature.length },
    });
    deps.logger.auth("challenge verified", { agentId });
    res.status(200).json({ verified: true });
  };
}