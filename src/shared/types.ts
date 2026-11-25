// src/shared/types.ts


export type AgentMode = "delegated" | "autonomous";

export interface Capability {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}


export interface AgentIdentity {
  id: string;
  name: string;
  mode: AgentMode;
  registeredAt: string;
  grantedCapabilities: string[];
}


export interface Grant {
  agentId: string;
  capability: string;
  constraints?: Record<string, unknown>;
  expiresAt?: string;
}


export type AuditEventKind =
  // Pillar 1 — auth handshake
  | "auth.register"
  | "auth.challenge"
  | "auth.token"
  | "auth.capabilities"
  | "chaos.inject" 
  // Pillar 2 — chaos / capability execution
  | "capability.execute"
  // Pillar 3 — wallet & inventory
  | "wallet.transfer"
  | "inventory.book"
  // Pillar 4 — shadow sandbox
  | "sandbox.intercept";


export type Verdict = "allowed" | "denied" | "blocked" | "violation";


export interface AuditEvent {
  id: string;
  timestamp: string;
  agentId: string;
  kind: AuditEventKind;
  capability?: string;
  verdict: Exclude<Verdict, "violation">;
  violations: string[];
  detail?: Record<string, unknown>;
}