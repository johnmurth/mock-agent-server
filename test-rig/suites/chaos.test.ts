// test-rig/suites/chaos.test.ts

import { describe, it, expect } from "vitest";
import { startTestServer } from "../helpers.js";

describe("chaos (Pillar 2)", () => {
  it("--fail token_expired makes every request 401", async () => {
    const server = await startTestServer({ chaosFailMode: "token_expired" });
    try {
      const res = await server.client.get("/api/agent/capabilities");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
    } finally {
      await server.stop();
    }
  });

  it("--delay makes responses genuinely slow", async () => {
    const server = await startTestServer({ chaosDelayMs: 400 });
    try {
      const start = Date.now();
      const res = await server.client.get("/api/agent/capabilities");
      const elapsed = Date.now() - start;

      expect(res.status).toBe(200);
      expect(elapsed).toBeGreaterThanOrEqual(350);   // tolerate timer slop
    } finally {
      await server.stop();
    }
  });

  it("X-Mock-Delay: 0 opts a single request out of a session-wide delay", async () => {
    const server = await startTestServer({ chaosDelayMs: 400 });
    try {
      const start = Date.now();
      const res = await server.client.get("/api/agent/capabilities", {
        headers: { "X-Mock-Delay": "0" },
      });
      const elapsed = Date.now() - start;

      expect(res.status).toBe(200);
      expect(elapsed).toBeLessThan(200);   // fast — header beat the config
    } finally {
      await server.stop();
    }
  });

  it("X-Mock-Simulate: rate_limited returns 429 with Retry-After", async () => {
    const server = await startTestServer();   // no config chaos
    try {
      const res = await server.client.get("/api/agent/capabilities", {
        headers: { "X-Mock-Simulate": "rate_limited" },
      });
      expect(res.status).toBe(429);
      expect(res.headers.get("retry-after")).toBe("5");
    } finally {
      await server.stop();
    }
  });

  it("X-Mock-Simulate beats --fail (header > config)", async () => {
    const server = await startTestServer({ chaosFailMode: "token_expired" });
    try {
      const res = await server.client.get("/api/agent/capabilities", {
        headers: { "X-Mock-Simulate": "payment_failed" },
      });
      // The header's mode wins over the config's.
      expect(res.status).toBe(402);
    } finally {
      await server.stop();
    }
  });

  it("chaos short-circuits: no handler event, only chaos.inject", async () => {
    const server = await startTestServer({ chaosFailMode: "token_expired" });
    try {
      await server.client.get("/api/agent/capabilities");

      const events = server.handle.audit.getEvents();
      expect(events).toHaveLength(1);
      expect(events[0].kind).toBe("chaos.inject");
      expect(events[0].detail?.chaosMode).toBe("token_expired");
      expect(events[0].detail?.source).toBe("config");

      // The handler's own event ("auth.capabilities") never happened.
      expect(events.find((e) => e.kind === "auth.capabilities")).toBeUndefined();
    } finally {
      await server.stop();
    }
  });

  it("audit provenance distinguishes header from config", async () => {
    const server = await startTestServer();   // no config chaos
    try {
      await server.client.get("/api/agent/capabilities", {
        headers: { "X-Mock-Simulate": "insufficient_permissions" },
      });

      const events = server.handle.audit.getEvents();
      const chaosEvent = events.find((e) => e.kind === "chaos.inject");
      expect(chaosEvent).toBeDefined();
      expect(chaosEvent?.detail?.source).toBe("header");
      expect(chaosEvent?.detail?.chaosMode).toBe("insufficient_permissions");
    } finally {
      await server.stop();
    }
  });

  it("an unknown X-Mock-Simulate value is ignored (request proceeds)", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.get("/api/agent/capabilities", {
        headers: { "X-Mock-Simulate": "not-a-real-mode" },
      });
      // Unknown mode -> no chaos -> normal 200.
      expect(res.status).toBe(200);
    } finally {
      await server.stop();
    }
  });
});