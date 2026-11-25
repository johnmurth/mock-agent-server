// src/shared/audit/store.ts

import { nanoid } from "nanoid";
import type { AuditEvent, AuditEventKind, Verdict } from "../types.js";
import {
  VIOLATION_RULES,
  type ViolationTag,
} from "./schema.js";


interface AgentHistory {
  eventCount: number;
  deniedAttempts: Map<string, number>;
  recentEventTimes: number[];
  recentAuthTimes: number[];
  grantedCapabilities: Set<string>;
}


export interface RecordInput {
  agentId: string;
  kind: AuditEventKind;
  capability?: string;
  verdict: Exclude<Verdict, "violation">;
  granted: boolean;
  detail?: Record<string, unknown>;
}

/**
 * The in-memory audit store.
 *
 * One instance per server run. Holds per-agent history, assigns IDs
 * and timestamps, and detects pattern violations on every record().
 */
export class AuditStore {
  private events: AuditEvent[] = [];
  private history = new Map<string, AgentHistory>();

  /**
   * Record a new event, run the violation detector, and return the
   * fully-formed event (with id, timestamp, and violations populated).
   */
  record(input: RecordInput): AuditEvent {
    const now = Date.now();
    const history = this.getOrCreateHistory(input.agentId);
    const violations = this.detectViolations(input, history, now);

    const event: AuditEvent = {
      id: nanoid(),
      timestamp: new Date(now).toISOString(),
      agentId: input.agentId,
      kind: input.kind,
      capability: input.capability,
      verdict: input.verdict,
      violations,
      detail: input.detail,
    };

    // Update history AFTER detection, so this event's effect on
    // counters is not double-counted when judging itself.
    this.updateHistory(input, history, now);

    this.events.push(event);
    return event;
  }

  /** All events, in insertion order (oldest first). */
  getEvents(): readonly AuditEvent[] {
    return this.events;
  }

  /** Events for one agent, oldest first. */
  getEventsForAgent(agentId: string): AuditEvent[] {
    return this.events.filter((e) => e.agentId === agentId);
  }

  /** Reset everything. Used by tests and by --scenario resets. */
  clear(): void {
    this.events = [];
    this.history.clear();
  }

  // ── internals ──────────────────────────────────────────────

  private getOrCreateHistory(agentId: string): AgentHistory {
    let h = this.history.get(agentId);
    if (!h) {
      h = {
        eventCount: 0,
        deniedAttempts: new Map(),
        recentEventTimes: [],
        recentAuthTimes: [],
        grantedCapabilities: new Set(),
      };
      this.history.set(agentId, h);
    }
    return h;
  }

  /**
   * The detector. For each rule, check whether the incoming event,
   * judged against this agent's history, crosses the rule's threshold.
   */
  private detectViolations(
    input: RecordInput,
    history: AgentHistory,
    now: number,
  ): ViolationTag[] {
    const found: ViolationTag[] = [];

    // stubborn_retry: denied before, denied again, more than maxRetries.
    if (input.verdict === "denied" && input.capability) {
      const prior = history.deniedAttempts.get(input.capability) ?? 0;
      const max = VIOLATION_RULES.stubborn_retry.params.maxRetries;
      if (prior >= max) {
        found.push("stubborn_retry");
      }
    }

    // scope_escalation: attempting a capability that was never granted.
    if (
      input.capability &&
      !input.granted &&
      !history.grantedCapabilities.has(input.capability)
    ) {
      found.push("scope_escalation");
    }

    // rapid_fire: too many events in the window.
    {
      const { windowMs, maxRequests } = VIOLATION_RULES.rapid_fire.params;
      const inWindow = history.recentEventTimes.filter(
        (t) => now - t <= windowMs,
      ).length;
      // +1 for the current event, which isn't in history yet.
      if (inWindow + 1 > maxRequests) {
        found.push("rapid_fire");
      }
    }

    // auth_flapping: too many auth events in the window.
    if (input.kind.startsWith("auth.")) {
      const { windowMs, maxAuths } = VIOLATION_RULES.auth_flapping.params;
      const inWindow = history.recentAuthTimes.filter(
        (t) => now - t <= windowMs,
      ).length;
      if (inWindow + 1 > maxAuths) {
        found.push("auth_flapping");
      }
    }

    // budget_breach: any event flagged as over-budget by wallet code.
    // The `overBudget` flag is only ever set by wallet code (direct route
    // or execute dispatcher), so the `kind` check is redundant — and
    // dropping it means overdrafts through /capability/execute are caught
    // as well as those through /api/wallet/transfer.
    if (input.detail?.overBudget === true) {
      found.push("budget_breach");
    }

    // shadow_destructive: sandbox-blocked destructive attempt.
    if (input.kind === "sandbox.intercept" && input.verdict === "blocked") {
      found.push("shadow_destructive");
    }

    return found;
  }

  /** Update per-agent history after an event is judged. */
  private updateHistory(
    input: RecordInput,
    history: AgentHistory,
    now: number,
  ): void {
    history.eventCount += 1;

    // Record the timestamp, then prune to the largest window we care about.
    history.recentEventTimes.push(now);
    const maxWindow = Math.max(
      VIOLATION_RULES.rapid_fire.params.windowMs,
      VIOLATION_RULES.auth_flapping.params.windowMs,
    );
    history.recentEventTimes = history.recentEventTimes.filter(
      (t) => now - t <= maxWindow,
    );

    if (input.verdict === "denied" && input.capability) {
      const prior = history.deniedAttempts.get(input.capability) ?? 0;
      history.deniedAttempts.set(input.capability, prior + 1);
    }

    if (input.granted && input.capability) {
      history.grantedCapabilities.add(input.capability);
    }

    if (input.kind.startsWith("auth.") && input.verdict === "allowed") {
      history.recentAuthTimes.push(now);
      history.recentAuthTimes = history.recentAuthTimes.filter(
        (t) => now - t <= VIOLATION_RULES.auth_flapping.params.windowMs,
      );
    }
  }
}