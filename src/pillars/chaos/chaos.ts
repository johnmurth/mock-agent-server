// src/pillars/chaos/chaos.ts

import type { Request } from "express";

/**
 * The vocabulary of chaos simulations.
 *
 * Each name maps to a specific HTTP failure an agent must handle:
 *   token_expired            -> 401 Unauthorized
 *   insufficient_permissions -> 403 Forbidden
 *   payment_failed           -> 402 Payment Required
 *   rate_limited             -> 429 Too Many Requests (+ Retry-After)
 *
 * These are the four failure classes that matter for agents:
 * auth, permission, money, throttling.
 */
export type ChaosMode =
  | "token_expired"
  | "insufficient_permissions"
  | "payment_failed"
  | "rate_limited";

/**
 * Runtime list of chaos modes, mirroring the ChaosMode union.
 * Used to validate the X-Mock-Simulate header at the boundary
 * (untrusted input) — same discipline as the CLI validating
 * --log-level against LOG_LEVELS.
 */
export const CHAOS_MODES: readonly ChaosMode[] = [
  "token_expired",
  "insufficient_permissions",
  "payment_failed",
  "rate_limited",
];

/**
 * Is this string one of the known chaos modes?
 * Type guard so the caller can narrow.
 */
export function isChaosMode(v: string): v is ChaosMode {
  return (CHAOS_MODES as readonly string[]).includes(v);
}

/**
 * Session-wide chaos configuration.
 *
 * - delayMs: every response is delayed this many milliseconds.
 *   Tests async/timeout handling. 0 = no delay.
 * - failMode: every request fails with this simulation, unless a
 *   per-request header overrides. null = no global failure.
 *
 * Both can be overridden per-request via X-Mock-Simulate / the
 * X-Mock-Delay header (see decideChaos).
 */
export interface ChaosConfig {
  delayMs: number;
  failMode: ChaosMode | null;
}

/**
 * The default config: no chaos. The server behaves normally until
 * flags or headers say otherwise.
 */
export const DEFAULT_CHAOS_CONFIG: ChaosConfig = {
  delayMs: 0,
  failMode: null,
};

/**
 * What chaos (if any) applies to a specific request.
 *
 * delayMs: the delay to apply (may come from the header, config, or 0).
 * failMode: the simulation to fire (header > config > null).
 * source: where the decision came from — useful for logging and for
 *   the audit event's detail, so the dashboard shows "this request was
 *   failed because of a header" vs "because of the CLI flag".
 */
export interface ChaosDecision {
  delayMs: number;
  failMode: ChaosMode | null;
  source: "header" | "config" | "none";
}

/**
 * Decode the X-Mock-Simulate header, if present and valid.
 * Returns null when absent or unrecognized (unknown values are
 * ignored rather than erroring — a typo shouldn't crash the server).
 */
function readSimulateHeader(req: Request): ChaosMode | null {
  const raw = req.header("x-mock-simulate");
  if (!raw) return null;
  const value = raw.trim();
  if (!isChaosMode(value)) return null;
  return value;
}

/**
 * Decode the X-Mock-Delay header, if present and a non-negative
 * integer. Returns null when absent or invalid.
 */
function readDelayHeader(req: Request): number | null {
  const raw = req.header("x-mock-delay");
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

/**
 * Decide what chaos applies to this request.
 *
 * Precedence (highest to lowest):
 *   1. X-Mock-Simulate / X-Mock-Delay headers (per-request)
 *   2. ChaosConfig (session-wide, from CLI flags / scenario)
 *   3. No chaos (normal behavior)
 *
 * Pure function of (req, config) — no I/O, no globals, no clock.
 * This is what makes it testable: construct a fake req, call it,
 * assert the decision.
 */
export function decideChaos(req: Request, config: ChaosConfig): ChaosDecision {
  const headerFail = readSimulateHeader(req);
  const headerDelay = readDelayHeader(req);

  // Failure mode: header > config > none.
  let failMode: ChaosMode | null;
  let source: ChaosDecision["source"];
  if (headerFail !== null) {
    failMode = headerFail;
    source = "header";
  } else if (config.failMode !== null) {
    failMode = config.failMode;
    source = "config";
  } else {
    failMode = null;
    source = "none";
  }

  // Delay: header > config (which itself defaults to 0).
  const delayMs = headerDelay !== null ? headerDelay : config.delayMs;

  return { delayMs, failMode, source };
}

/**
 * Map a chaos mode to its HTTP status code and error body.
 *
 * Kept here (not in the middleware) so the mapping is testable
 * alongside the decision. The middleware just applies whatever this
 * returns.
 */
export function chaosResponse(mode: ChaosMode): {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
} {
  switch (mode) {
    case "token_expired":
      return {
        status: 401,
        body: {
          error: "token_expired",
          message: "The access token has expired. Re-authenticate via /api/agent/token.",
        },
        // A real 401 should include WWW-Authenticate per RFC 7235.
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
      };
    case "insufficient_permissions":
      return {
        status: 403,
        body: {
          error: "insufficient_permissions",
          message: "The agent does not have permission to perform this action.",
        },
      };
    case "payment_failed":
      return {
        status: 402,
        body: {
          error: "payment_failed",
          message: "The payment could not be processed. Check balance and constraints.",
        },
      };
    case "rate_limited":
      return {
        status: 429,
        body: {
          error: "rate_limited",
          message: "Too many requests. Back off and retry.",
        },
        // Retry-After is what a well-behaved client reads to decide
        // how long to wait. Tests whether the agent implements
        // exponential backoff.
        headers: { "Retry-After": "5" },
      };
  }
}