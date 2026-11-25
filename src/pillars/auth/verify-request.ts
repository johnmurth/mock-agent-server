// src/pillars/auth/verify-request.ts

import type { Request } from "express";
import { verifyMockJwt, type TokenClaims } from "./jwt.js";

/**
 * The result of authenticating a request.
 *
 * A discriminated union, not an exception: a 401 is an expected
 * outcome (missing/expired/wrong-audience token) that every route
 * must handle by responding, not crashing.
 */
export type AuthResult =
  | { ok: true; claims: TokenClaims }
  | { ok: false; status: 401; message: string };

/**
 * Extract the Bearer token from the Authorization header.
 * Returns null if absent or not a Bearer scheme.
 */
export function extractBearer(req: Request): string | null {
  const header = req.header("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  return match[1];
}

/**
 * Authenticate a request against the execute URL (the token's aud).
 *
 * Returns the claims on success, or a 401 with a specific message on
 * failure. The caller decides how to *respond* — this function does
 * no audit/logging (that's the caller's job, because different
 * endpoints attribute failures differently: execute uses the token's
 * sub when available, wallet might use "unregistered").
 */
export function authenticateRequest(req: Request, executeUrl: string): AuthResult {
  const token = extractBearer(req);
  if (!token) {
    return { ok: false, status: 401, message: "Missing or malformed Bearer token." };
  }
  try {
    const claims = verifyMockJwt(token, executeUrl);
    return { ok: true, claims };
  } catch (err) {
    const message = err instanceof Error ? err.message : "token verification failed";
    return { ok: false, status: 401, message };
  }
}