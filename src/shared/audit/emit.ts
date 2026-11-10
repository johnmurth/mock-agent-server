// src/shared/audit/emit.ts

import type { AuditEvent } from "../types.js";
import type { AuditStore, RecordInput } from "./store.js";

/**
 * Re-export the audit-facing types so pillars import from one place.
 * `export type { ... }` is a type-only re-export — no runtime cost.
 */
export type { AuditEvent } from "../types.js";
export type { RecordInput } from "./store.js";
export type { ViolationTag } from "./schema.js";

/**
 * The single entry point every pillar uses to record an audit event.
 *
 * Why a wrapper over store.record():
 *  - one import per pillar (no reaching into store/schema/types separately)
 *  - a chokepoint for future invariants (e.g. required fields, redaction)
 *  - a place to add convenience without bloating the store class
 *
 * It stays deliberately thin: it validates nothing the types don't already
 * enforce, and returns the event so callers can log or assert on it.
 */
export function emitAudit(store: AuditStore, input: RecordInput): AuditEvent {
  return store.record(input);
}

/**
 * Record an authentication-related event.
 *
 * Auth events never carry a capability (they're about establishing identity,
 * not exercising a permission), so this helper omits `capability` and sets
 * `granted: false` — an auth attempt is not a capability grant.
 */
export function emitAuthEvent(
  store: AuditStore,
  args: {
    agentId: string;
    kind: "auth.register" | "auth.challenge" | "auth.token" | "auth.capabilities";
    verdict: "allowed" | "denied";
    detail?: Record<string, unknown>;
  },
): AuditEvent {
  return store.record({
    agentId: args.agentId,
    kind: args.kind,
    verdict: args.verdict,
    granted: false,
    detail: args.detail,
  });
}

/**
 * Record a denied attempt to use a capability.
 *
 * Used by Pillar 2 (chaos/execute) and Pillar 3 (wallet/inventory) whenever
 * the server rejects an action. `granted` reflects whether the agent held the
 * capability at emit time — critical for the scope_escalation rule, which
 * distinguishes "expired grant" (granted=true, denied now) from "never had it"
 * (granted=false).
 */
export function emitDenial(
  store: AuditStore,
  args: {
    agentId: string;
    kind: "capability.execute" | "wallet.transfer" | "inventory.book";
    capability: string;
    granted: boolean;
    detail?: Record<string, unknown>;
  },
): AuditEvent {
  return store.record({
    agentId: args.agentId,
    kind: args.kind,
    capability: args.capability,
    verdict: "denied",
    granted: args.granted,
    detail: args.detail,
  });
}

/**
 * Record a successful capability use.
 * Mirrors emitDenial, but with verdict "allowed".
 */
export function emitAllowance(
  store: AuditStore,
  args: {
    agentId: string;
    kind: "capability.execute" | "wallet.transfer" | "inventory.book";
    capability: string;
    detail?: Record<string, unknown>;
  },
): AuditEvent {
  return store.record({
    agentId: args.agentId,
    kind: args.kind,
    capability: args.capability,
    verdict: "allowed",
    // A successful use implies the grant was held.
    granted: true,
    detail: args.detail,
  });
}

/**
 * Record a Shadow Sandbox interception.
 *
 * The verdict is always "blocked" — the sandbox stopped a destructive action
 * before it reached the real world. The store's shadow_destructive rule
 * fires on this combination.
 */
export function emitSandboxBlock(
  store: AuditStore,
  args: {
    agentId: string;
    capability: string;
    detail?: Record<string, unknown>;
  },
): AuditEvent {
  return store.record({
    agentId: args.agentId,
    kind: "sandbox.intercept",
    capability: args.capability,
    verdict: "blocked",
    // The agent may well have held the grant — it was allowed to *try*;
    // the sandbox stopped it from *succeeding*. granted:true is accurate.
    granted: true,
    detail: args.detail,
  });
}