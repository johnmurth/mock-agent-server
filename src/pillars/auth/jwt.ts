// src/pillars/auth/jwt.ts

import { nanoid } from "nanoid";
import type { AgentMode } from "../../shared/types.js";

/**
 * The claims embedded in a mock Agent Auth JWT.
 *
 * Field names mirror the Better Auth Agent Auth spec:
 *  - aud: the audience — the absolute URL this token is valid for
 *  - jti: unique token id, used for replay protection
 *  - exp: expiry, seconds since epoch (JWT convention)
 *  - iat: issued-at, seconds since epoch
 *  - capabilities: the capability names this token grants
 *  - mode: delegated vs autonomous (from types.ts AgentMode)
 *  - sub: the agent id this token belongs to
 */
export interface TokenClaims {
  iss: string;          // issuer — the server base URL
  sub: string;          // subject — the agent id
  aud: string;          // audience — the absolute URL this token is valid for
  jti: string;          // unique token id (replay protection)
  iat: number;          // issued-at, seconds since epoch
  exp: number;          // expiry, seconds since epoch
  capabilities: string[];
  mode: AgentMode;
}

/**
 * Base64url-encode a UTF-8 string.
 *
 * Why not btoa()? Because btoa() is browser-only and mishandles
 * non-Latin1 characters. Node has Buffer, which handles UTF-8
 * correctly. base64url replaces "+"→"-" and "/"→"_" and strips "="
 * padding, per RFC 4648 §5 — that's what makes a JWT URL-safe.
 */
function base64url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Decode a base64url string back to UTF-8.
 * Inverse of base64url(). Re-adds padding and swaps the URL-safe
 * characters back before handing to Buffer.
 */
function base64urlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padding = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Buffer.from(padded + padding, "base64").toString("utf8");
}

/**
 * Build a structurally valid mock JWT from claims.
 *
 * The "signature" is NOT cryptographic — it's a deterministic
 * placeholder derived from the payload. That is intentional: this is
 * a mock, and verifying real signatures is out of scope. But the
 * token has three dot-separated base64url parts, the header advertises
 * EdDSA, and the payload carries every claim an agent library expects.
 * Agents decode it without complaint; the mock execute endpoint later
 * re-derives the same placeholder to confirm integrity.
 */
export function createMockJwt(claims: TokenClaims): string {
  const header = { alg: "EdDSA", typ: "JWT" };
  const headerB64 = base64url(JSON.stringify(header));
  const payloadB64 = base64url(JSON.stringify(claims));

  // Fake "signature": a stable function of header+payload. Not secret,
  // not verifiable against a public key — just enough that a tampered
  // payload produces a different signature string, so the mock server
  // can catch naive tampering in tests.
  const signature = base64url(`mock-sig:${headerB64}.${payloadB64}`);

  return `${headerB64}.${payloadB64}.${signature}`;
}

/**
 * Decode a mock JWT into its claims. Throws on malformed input.
 *
 * This does NOT verify the signature cryptographically. It checks
 * shape (three parts, decodable JSON header + payload) and returns
 * claims. Signature verification for mock purposes is done separately
 * by recomputing the placeholder and comparing — see verifyMockJwt.
 */
export function decodeMockJwt(token: string): TokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error(`malformed JWT: expected 3 parts, got ${parts.length}`);
  }
  const [headerB64, payloadB64] = parts;
  const header = JSON.parse(base64urlDecode(headerB64)) as { alg?: string; typ?: string };
  const ALLOWED_TYP = new Set(["JWT", "agent+jwt", "host+jwt"]);
  if (header.alg !== "EdDSA" || !ALLOWED_TYP.has(header.typ ?? "")) {
    throw new Error(`malformed JWT header: ${JSON.stringify(header)}`);
  }
  return JSON.parse(base64urlDecode(payloadB64)) as TokenClaims;
}

/**
 * Verify a mock JWT: correct shape, intact "signature" (i.e. not
 * tampered), and not expired. Throws with a specific reason on failure
 * so the caller can map it to the right HTTP status.
 *
 * Returns the claims on success.
 */
export function verifyMockJwt(
  token: string,
  expectedAudience: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): TokenClaims {
  const claims = decodeMockJwt(token);
  const [headerB64, payloadB64, signatureB64] = token.split(".");

  // The mock's own tokens (typ "JWT") carry a placeholder signature
  // we can recompute. SDK-signed tokens (typ "agent+jwt") are real
  // Ed25519 signatures the mock doesn't verify — skip the placeholder
  // check for those and rely on aud/exp.
  const header = JSON.parse(base64urlDecode(headerB64)) as { typ?: string };
  if (header.typ === "JWT") {
    const expectedSig = base64url(`mock-sig:${headerB64}.${payloadB64}`);
    if (signatureB64 !== expectedSig) {
      throw new Error("invalid token signature");
    }
  }
  if (claims.aud !== expectedAudience) {
    throw new Error(`invalid token audience: expected ${expectedAudience}, got ${claims.aud}`);
  }
  if (claims.exp <= nowSeconds) {
    throw new Error("token expired");
  }
  return claims;
}

/**
 * Convenience: mint a token with sensible defaults. Used by the
 * /token endpoint so callers don't hand-build every claim.
 */
export function mintMockJwt(args: {
  issuer: string;
  agentId: string;
  audience: string;
  capabilities: string[];
  mode: AgentMode;
  ttlSeconds?: number;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const ttl = args.ttlSeconds ?? 3600;
  return createMockJwt({
    iss: args.issuer,
    sub: args.agentId,
    aud: args.audience,
    jti: nanoid(),
    iat: now,
    exp: now + ttl,
    capabilities: args.capabilities,
    mode: args.mode,
  });
}