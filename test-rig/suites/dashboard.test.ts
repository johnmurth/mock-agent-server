// test-rig/suites/dashboard.test.ts

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("dashboard (audit trail)", () => {
  let server: TestServerHandle;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("GET /dashboard serves HTML", async () => {
    const res = await fetch(`${server.baseUrl}/dashboard`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Mock Agent Server");
    expect(html).toContain("Saved budget");
  });

  it("GET /api/dashboard/events returns empty state for a fresh server", async () => {
    const res = await server.client.get<{
      events: unknown[];
      stats: { total: number; savedUsd: number; cycles: number };
    }>("/api/dashboard/events");
    expect(res.status).toBe(200);
    expect(res.body.events).toEqual([]);
    expect(res.body.stats.total).toBe(0);
    expect(res.body.stats.cycles).toBe(0);
    expect(res.body.stats.savedUsd).toBe(0);
  });

  it("GET /api/dashboard/events reflects a handshake", async () => {
    await server.client.handshake("dash-test");

    const res = await server.client.get<{
      events: Array<{ kind: string; verdict: string }>;
      stats: {
        total: number;
        byVerdict: Record<string, number>;
        cycles: number;
        savedUsd: number;
        agents: string[];
      };
    }>("/api/dashboard/events");

    expect(res.status).toBe(200);
    expect(res.body.stats.total).toBe(3);          // register, challenge, token
    expect(res.body.stats.cycles).toBe(1);          // one auth.token
    expect(res.body.stats.byVerdict.allowed).toBe(3);
    expect(res.body.stats.byVerdict.denied).toBe(0);
    expect(res.body.stats.savedUsd).toBeCloseTo(0.01, 2);  // 1 cycle * 0.008 -> rounded to 0.01
    expect(res.body.stats.agents.length).toBe(1);
    expect(res.body.stats.agents[0]).toMatch(/^agent_/);
  });

  it("savedUsd scales with the number of completed cycles", async () => {
    await server.client.handshake("a");
    await server.client.handshake("b");
    await server.client.handshake("c");

    const res = await server.client.get<{ stats: { cycles: number; savedUsd: number } }>(
      "/api/dashboard/events",
    );
    expect(res.body.stats.cycles).toBe(3);
    // 3 * 0.008 = 0.024 -> rounds to 0.02
    expect(res.body.stats.savedUsd).toBeCloseTo(0.02, 2);
  });

  it("GET /api/dashboard/events?agentId= filters to one agent", async () => {
    const a = await server.client.handshake("agent-a");
    await server.client.handshake("agent-b");

    const res = await server.client.get<{
      events: Array<{ agentId: string }>;
      stats: { total: number; agents: string[] };
    }>(`/api/dashboard/events?agentId=${encodeURIComponent(a.agentId)}`);

    expect(res.status).toBe(200);
    // Only agent A's three handshake events.
    expect(res.body.stats.total).toBe(3);
    expect(res.body.events.every((e) => e.agentId === a.agentId)).toBe(true);
    expect(res.body.stats.agents).toEqual([a.agentId]);
  });

  it("violation counts appear after an overdraft", async () => {
    const { token } = await server.client.handshake();
    // Trigger a budget_breach.
    await server.client.authPost("/capability/execute", token, {
      capability: "wallet:pay",
      arguments: { amount: 500, merchantId: "m1" },
    });

    const res = await server.client.get<{
      stats: { violationCounts: Record<string, number> };
    }>("/api/dashboard/events");

    expect(res.body.stats.violationCounts.budget_breach).toBe(1);
  });

  it("GET /api/dashboard/rules returns all six rules", async () => {
    const res = await server.client.get<{
      rules: Array<{ tag: string; label: string; severity: string }>;
    }>("/api/dashboard/rules");

    expect(res.status).toBe(200);
    expect(res.body.rules).toHaveLength(6);
    const tags = res.body.rules.map((r) => r.tag);
    expect(tags).toContain("budget_breach");
    expect(tags).toContain("stubborn_retry");
    expect(tags).toContain("scope_escalation");
    expect(tags).toContain("rapid_fire");
    expect(tags).toContain("auth_flapping");
    expect(tags).toContain("shadow_destructive");
    // Labels and severity are present.
    for (const r of res.body.rules) {
      expect(r.label.length).toBeGreaterThan(0);
      expect(["low", "medium", "high", "critical"]).toContain(r.severity);
    }
  });
});