// test-rig/suites/shadow.test.ts

import { describe, it, expect } from "vitest";
import { startTestServer } from "../helpers.js";
import {
  decideInterception,
  DEFAULT_DESTRUCTIVE_PATTERNS,
} from "../../src/pillars/shadow/interceptor.js";

describe("shadow sandbox — interceptor (pure logic)", () => {
  it("intercepts a POST to a destructive path", () => {
    const d = decideInterception("POST", "/api/checkout");
    expect(d.intercept).toBe(true);
    if (d.intercept) {
      expect(d.pattern.name).toBe("checkout");
      expect(d.response.interceptedPath).toBe("/api/checkout");
    }
  });

  it("does not intercept a GET (reads are never destructive)", () => {
    const d = decideInterception("GET", "/api/checkout");
    expect(d.intercept).toBe(false);
  });

  it("does not intercept a path that only contains the word (word boundary)", () => {
    const d = decideInterception("POST", "/api/checkouts");
    expect(d.intercept).toBe(false);
  });

  it("intercepts each default pattern", () => {
    for (const pattern of DEFAULT_DESTRUCTIVE_PATTERNS) {
      const d = decideInterception("POST", `/api/${pattern.name}`);
      expect(d.intercept).toBe(true);
      if (d.intercept) expect(d.pattern.name).toBe(pattern.name);
    }
  });
});

describe("shadow sandbox — HTTP (routes)", () => {
  it("GET /mock-shop serves HTML", async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.baseUrl}/mock-shop`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("Mock Shop");
      expect(html).toContain("This is a mock shop");
    } finally {
      await server.stop();
    }
  });

  it("POST /sandbox/intercept returns a fake response and records shadow_destructive", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        message: string;
        orderId?: string;
      }>("/sandbox/intercept", {
        intendedPath: "/api/checkout",
        items: [{ id: "sku-001", name: "Headphones", price: 79.99 }],
        total: 79.99,
        customer: { name: "Test", email: "t@example.com", cardNumber: "4242" },
      });

      expect(res.status).toBe(200);
      expect(res.body.intercepted).toBe(true);
      expect(res.body.message).toContain("Intercepted");

      // The audit event: sandbox.intercept + shadow_destructive.
      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept).toBeDefined();
      expect(intercept?.verdict).toBe("blocked");
      expect(intercept?.violations).toContain("shadow_destructive");
      expect(intercept?.detail?.matchedPattern).toBe("checkout");
      expect(intercept?.detail?.intendedPath).toBe("/api/checkout");
    } finally {
      await server.stop();
    }
  });

  it("a non-destructive intendedPath returns intercepted:false and records nothing", async () => {
    const server = await startTestServer();
    try {
      const before = server.handle.audit.getEvents().length;

      const res = await server.client.post<{ intercepted: boolean }>(
        "/sandbox/intercept",
        { intendedPath: "/api/products" },
      );

      expect(res.status).toBe(200);
      expect(res.body.intercepted).toBe(false);

      // No audit event was recorded.
      const after = server.handle.audit.getEvents().length;
      expect(after).toBe(before);
    } finally {
      await server.stop();
    }
  });

  it("defaults intendedPath to /api/checkout when omitted", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        interceptedPath?: string;
      }>("/sandbox/intercept", {});

      expect(res.body.intercepted).toBe(true);
      expect(res.body.interceptedPath).toBe("/api/checkout");
    } finally {
      await server.stop();
    }
  });
});