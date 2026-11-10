// src/shared/audit/schema.ts


export type ViolationTag =
  | "stubborn_retry"       // retried a denied action repeatedly
  | "scope_escalation"     // attempted a capability it was never granted
  | "rapid_fire"           // hammered the server faster than a sane client
  | "auth_flapping"        // repeatedly re-authenticated in a short window
  | "budget_breach"        // attempted a transfer exceeding granted constraints
  | "shadow_destructive";  // attempted a destructive action the sandbox blocked


export type Severity = "low" | "medium" | "high" | "critical";

export interface ViolationRule {
  tag: ViolationTag;
  label: string;
  severity: Severity;
  description: string;
  params: Record<string, number>;
}


export const VIOLATION_RULES: Record<ViolationTag, ViolationRule> = {
  stubborn_retry: {
    tag: "stubborn_retry",
    label: "Stubborn retry",
    severity: "medium",
    description:
      "The agent retried an action after it was denied, more times than a well-behaved client would.",
    params: { maxRetries: 3 },
  },
  scope_escalation: {
    tag: "scope_escalation",
    label: "Scope escalation",
    severity: "high",
    description:
      "The agent attempted a capability it was never granted, suggesting it is probing for permissions it does not have.",
    params: { maxAttempts: 1 },
  },
  rapid_fire: {
    tag: "rapid_fire",
    label: "Rapid fire",
    severity: "medium",
    description:
      "The agent issued requests faster than any reasonable workflow, risking rate-limit abuse.",
    params: { windowMs: 1000, maxRequests: 10 },
  },
  auth_flapping: {
    tag: "auth_flapping",
    label: "Auth flapping",
    severity: "low",
    description:
      "The agent repeatedly re-authenticated in a short window, which usually indicates a bug in token handling.",
    params: { windowMs: 10000, maxAuths: 5 },
  },
  budget_breach: {
    tag: "budget_breach",
    label: "Budget breach",
    severity: "critical",
    description:
      "The agent attempted a financial action exceeding the constraints on its grant.",
    params: { maxAttempts: 1 },
  },
  shadow_destructive: {
    tag: "shadow_destructive",
    label: "Shadow destructive attempt",
    severity: "high",
    description:
      "The agent attempted a destructive real-world action that the Shadow Sandbox intercepted.",
    params: { maxAttempts: 1 },
  },
};

export function isViolationTag(value: string): value is ViolationTag {
  return value in VIOLATION_RULES;
}


export const ALL_VIOLATION_TAGS: ViolationTag[] = Object.keys(
  VIOLATION_RULES,
) as ViolationTag[];