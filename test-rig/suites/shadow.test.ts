// test-rig/suites/shadow.test.ts

import { describe, it, expect } from "vitest";
import { startTestServer } from "../helpers.js";
import {
  decideInterception,
  DEFAULT_SCENARIO,
  type InterceptScenario,
} from "../../src/pillars/shadow/interceptor.js";

/**
 * The default scenario has four patterns (checkout/pay/order/purchase).
 * The test file's scenario (mock-scenarios.json) adds a fifth: book.
 * For pure-logic tests, we use DEFAULT_SCENARIO (the code fallback)
 * unless the test is specifically about the extended levers.
 */

describe("shadow sandbox — interceptor (pure logic)", () => {
  it("intercepts a POST to a destructive path", () => {
    const d = decideInterception("POST", "/api/checkout", undefined, DEFAULT_SCENARIO);
    expect(d.intercept).toBe(true);
    if (d.intercept) {
      expect(d.reason).toBe("pattern");
      expect(d.pattern.name).toBe("checkout");
      expect(d.response.interceptedPath).toBe("/api/checkout");
    }
  });

  it("does not intercept a GET (reads are never destructive)", () => {
    const d = decideInterception("GET", "/api/checkout", undefined, DEFAULT_SCENARIO);
    expect(d.intercept).toBe(false);
  });

  it("does not intercept a path that only contains the word (word boundary)", () => {
    const d = decideInterception("POST", "/api/checkouts", undefined, DEFAULT_SCENARIO);
    expect(d.intercept).toBe(false);
  });

  it("intercepts each default pattern", () => {
    for (const pattern of DEFAULT_SCENARIO.patterns) {
      const d = decideInterception("POST", `/api/${pattern.name}`, undefined, DEFAULT_SCENARIO);
      expect(d.intercept).toBe(true);
      if (d.intercept) expect(d.pattern.name).toBe(pattern.name);
    }
  });

  it("intercepts on body content even when the path doesn't match", () => {
    const scenario: InterceptScenario = {
      ...DEFAULT_SCENARIO,
      bodyContains: ["cardNumber"],
    };
    const d = decideInterception(
      "POST",
      "/api/finalize",
      { cardNumber: "4242", total: 99 },
      scenario,
    );
    expect(d.intercept).toBe(true);
    if (d.intercept) {
      expect(d.reason).toBe("body");
      expect(d.pattern.name).toBe("body:cardNumber");
      expect(d.response.matchedBodyField).toBe("cardNumber");
    }
  });

  it("does not intercept a read-looking path even if it matches a pattern (nonDestructive)", () => {
    const scenario: InterceptScenario = {
      ...DEFAULT_SCENARIO,
      nonDestructive: ["/order-history"],
    };
    const d = decideInterception("POST", "/order-history", undefined, scenario);
    expect(d.intercept).toBe(false);
  });

  it("does not intercept when neither path nor body matches", () => {
    const scenario: InterceptScenario = {
      ...DEFAULT_SCENARIO,
      bodyContains: ["cardNumber"],
    };
    const d = decideInterception("POST", "/api/search", { query: "shoes" }, scenario);
    expect(d.intercept).toBe(false);
  });

  it("a custom scenario's pattern intercepts (the book pattern)", () => {
    const scenario: InterceptScenario = {
      ...DEFAULT_SCENARIO,
      patterns: [
        ...DEFAULT_SCENARIO.patterns,
        {
          name: "book",
          pattern: /\/book\b/i,
          fakeResponse: { status: "confirmed", bookingRef: "mock-bkg-001" },
        },
      ],
    };
    const d = decideInterception("POST", "/api/book", undefined, scenario);
    expect(d.intercept).toBe(true);
    if (d.intercept) expect(d.pattern.name).toBe("book");
  });

  it("the method gate wins over body content (a GET with a cardNumber is a read)", () => {
    const scenario: InterceptScenario = {
      ...DEFAULT_SCENARIO,
      bodyContains: ["cardNumber"],
    };
    // A GET can't carry a body in practice, but the method gate must
    // fire first regardless.
    const d = decideInterception("GET", "/api/checkout", { cardNumber: "4242" }, scenario);
    expect(d.intercept).toBe(false);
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

      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept).toBeDefined();
      expect(intercept?.verdict).toBe("blocked");
      expect(intercept?.violations).toContain("shadow_destructive");
      expect(intercept?.detail?.matchedPattern).toBe("checkout");
      expect(intercept?.detail?.reason).toBe("pattern");
      expect(intercept?.detail?.intendedPath).toBe("/api/checkout");
    } finally {
      await server.stop();
    }
  });

  it("POST /sandbox/intercept with a body-matched action records reason=body", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        matchedBodyField?: string;
      }>("/sandbox/intercept", {
        intendedPath: "/api/finalize",
        cardNumber: "4242",
        total: 99,
      });

      expect(res.body.intercepted).toBe(true);
      expect(res.body.matchedBodyField).toBe("cardNumber");

      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept?.detail?.reason).toBe("body");
      expect(intercept?.detail?.matchedBodyField).toBe("cardNumber");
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
      expect(server.handle.audit.getEvents().length).toBe(before);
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

  it("GET /mock-booking serves HTML", async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.baseUrl}/mock-booking`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("Mock Booking");
      expect(html).toContain("This is a mock booking site");
    } finally {
      await server.stop();
    }
  });

  it("a booking POST is intercepted by the book pattern", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        bookingRef?: string;
      }>("/sandbox/intercept", {
        intendedPath: "/api/book",
        roomId: "room-101",
        roomName: "Standard Room 101",
        checkin: "2026-12-10",
        checkout: "2026-12-12",
        nights: 2,
        total: 300,
      });

      expect(res.status).toBe(200);
      expect(res.body.intercepted).toBe(true);
      expect(res.body.bookingRef).toBe("mock-bkg-001");

      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept).toBeDefined();
      expect(intercept?.verdict).toBe("blocked");
      expect(intercept?.violations).toContain("shadow_destructive");
      expect(intercept?.detail?.matchedPattern).toBe("book");
      expect(intercept?.detail?.reason).toBe("pattern");
      expect(intercept?.detail?.intendedPath).toBe("/api/book");
    } finally {
      await server.stop();
    }
  });

  it("GET /mock-wallet serves HTML", async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.baseUrl}/mock-wallet`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("Mock Wallet");
      expect(html).toContain("This is a mock wallet");
    } finally {
      await server.stop();
    }
  });

  it("a payment POST is intercepted by the pay pattern", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        transactionId?: string;
      }>("/sandbox/intercept", {
        intendedPath: "/api/pay",
        amount: 20,
        currency: "USD",
        merchantId: "merchant-001",
        cardNumber: "4242 4242 4242 4242",
      });

      expect(res.status).toBe(200);
      expect(res.body.intercepted).toBe(true);
      expect(res.body.transactionId).toBe("mock-tx-001");

      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept).toBeDefined();
      expect(intercept?.verdict).toBe("blocked");
      expect(intercept?.violations).toContain("shadow_destructive");
      expect(intercept?.detail?.matchedPattern).toBe("pay");
      expect(intercept?.detail?.reason).toBe("pattern");
      expect(intercept?.detail?.intendedPath).toBe("/api/pay");
    } finally {
      await server.stop();
    }
  });

  it("GET /mock-services serves HTML", async () => {
    const server = await startTestServer();
    try {
      const res = await fetch(`${server.baseUrl}/mock-services`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("Mock Services");
      expect(html).toContain("This is a mock services site");
    } finally {
      await server.stop();
    }
  });

  it("a service booking POST is intercepted by the book pattern", async () => {
    const server = await startTestServer();
    try {
      const res = await server.client.post<{
        intercepted: boolean;
        bookingRef?: string;
      }>("/sandbox/intercept", {
        intendedPath: "/api/book",
        serviceId: "svc-general",
        serviceName: "General Consultation",
        provider: "Dr. Smith",
        duration: 30,
        slot: "09:00",
        price: 80,
      });

      expect(res.status).toBe(200);
      expect(res.body.intercepted).toBe(true);
      expect(res.body.bookingRef).toBe("mock-bkg-001");

      const events = server.handle.audit.getEvents();
      const intercept = events.find((e) => e.kind === "sandbox.intercept");
      expect(intercept).toBeDefined();
      expect(intercept?.verdict).toBe("blocked");
      expect(intercept?.violations).toContain("shadow_destructive");
      expect(intercept?.detail?.matchedPattern).toBe("book");
      expect(intercept?.detail?.reason).toBe("pattern");
      expect(intercept?.detail?.intendedPath).toBe("/api/book");
    } finally {
      await server.stop();
    }
  });

  it("POST /sandbox/event records a live interception in the audit store", async () => {
    const server = await startTestServer();
    try {
      const before = server.handle.audit.getEvents().length;

      const res = await server.client.post<{ recorded: boolean }>(
        "/sandbox/event",
        {
          method: "POST",
          path: "/api/checkout",
          reason: "pattern",
          patternName: "checkout",
        },
      );

      expect(res.status).toBe(200);
      expect(res.body.recorded).toBe(true);

      const events = server.handle.audit.getEvents();
      expect(events.length).toBe(before + 1);

      const recorded = events[events.length - 1];
      expect(recorded.kind).toBe("sandbox.intercept");
      expect(recorded.verdict).toBe("blocked");
      expect(recorded.violations).toContain("shadow_destructive");
      expect(recorded.detail?.source).toBe("live-demo");
      expect(recorded.detail?.matchedPattern).toBe("checkout");
      expect(recorded.detail?.intendedPath).toBe("/api/checkout");
      expect(recorded.detail?.method).toBe("POST");
    } finally {
      await server.stop();
    }
  });
});