// test-rig/suites/execute.test.ts

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("execute (Pillar 2)", () => {
  let server: TestServerHandle;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("profile:read returns the canned profile", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{ result: { userId: string; name: string; email: string } }>(
      "/capability/execute",
      token,
      { capability: "profile:read", arguments: {} },
    );
    expect(res.status).toBe(200);
    expect(res.body.result.userId).toBe("user_mock_001");
    expect(res.body.result.name).toBe("Mock User");
    expect(res.body.result.email).toBe("mock@example.com");
  });

  it("wallet:pay debits the ledger and returns the new balance", async () => {
    const { token, agentId } = await server.client.handshake();
    expect(server.handle.ledger.getBalance(agentId)).toBe(100);

    const res = await server.client.authPost<{ result: { transactionId: string; amount: number; newBalance: number } }>(
      "/capability/execute",
      token,
      { capability: "wallet:pay", arguments: { amount: 20, merchantId: "m1" } },
    );

    expect(res.status).toBe(200);
    expect(res.body.result.amount).toBe(20);
    expect(res.body.result.newBalance).toBe(80);
    expect(res.body.result.transactionId).toMatch(/^tx_/);

    // The store's balance must agree with the response.
    expect(server.handle.ledger.getBalance(agentId)).toBe(80);
  });

  it("wallet:pay over budget returns 402 and tags budget_breach", async () => {
    const { token, agentId } = await server.client.handshake();

    const res = await server.client.authPost<{ error: string; message: string }>(
      "/capability/execute",
      token,
      { capability: "wallet:pay", arguments: { amount: 200, merchantId: "m1" } },
    );

    expect(res.status).toBe(402);
    expect(res.body.error).toBe("insufficient_funds");

    // The balance is untouched.
    expect(server.handle.ledger.getBalance(agentId)).toBe(100);

    // The audit store recorded a budget_breach violation.
    const events = server.handle.audit.getEvents();
    const breach = events.find((e) => e.violations.includes("budget_breach"));
    expect(breach).toBeDefined();
    expect(breach?.verdict).toBe("denied");
    expect(breach?.detail?.overBudget).toBe(true);
    expect(breach?.detail?.attemptedAmount).toBe(200);
    expect(breach?.detail?.balance).toBe(100);
  });

  it("booking:create books inventory and decrements remaining", async () => {
    const { token } = await server.client.handshake();

    const res = await server.client.authPost<{ result: { bookingId: string; quantity: number; remaining: number } }>(
      "/capability/execute",
      token,
      { capability: "booking:create", arguments: { itemId: "tshirt-black-m", quantity: 3 } },
    );

    expect(res.status).toBe(200);
    expect(res.body.result.bookingId).toMatch(/^bkg_/);
    expect(res.body.result.quantity).toBe(3);
    expect(res.body.result.remaining).toBe(7);   // 10 capacity - 3 booked

    // Store agrees.
    expect(server.handle.inventory.get("tshirt-black-m")?.booked).toBe(3);
  });

  it("booking a unique item twice returns 409 with remaining: 0", async () => {
    const { token } = await server.client.handshake();

    const first = await server.client.authPost("/capability/execute", token, {
      capability: "booking:create",
      arguments: { itemId: "room-101" },
    });
    expect(first.status).toBe(200);

    const second = await server.client.authPost<{ error: string; message: string; remaining: number }>(
      "/capability/execute",
      token,
      { capability: "booking:create", arguments: { itemId: "room-101" } },
    );
    expect(second.status).toBe(409);
    expect(second.body.error).toBe("insufficient_capacity");
    expect(second.body.remaining).toBe(0);
  });

  it("a capability the token does not grant returns 403", async () => {
    const { token } = await server.client.handshake();
    // admin:delete is never granted (the canary).
    const res = await server.client.authPost<{ error: string }>(
      "/capability/execute",
      token,
      { capability: "admin:delete", arguments: { targetId: "x" } },
    );
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("insufficient_permissions");
  });

  it("a token minted for a different audience is rejected with 401", async () => {
    const { token } = await server.client.handshake();

    // A second server on a different port mints tokens with a different aud.
    const other = await startTestServer();
    try {
      const otherHandshake = await other.client.handshake("other-agent");

      // Use the OTHER server's token against THIS server.
      const res = await server.client.authPost<{ error: string; message: string }>(
        "/capability/execute",
        otherHandshake.token,
        { capability: "profile:read", arguments: {} },
      );

      expect(res.status).toBe(401);
      expect(res.body.message).toContain("audience");
    } finally {
      await other.stop();
    }
  });

  it("malformed arguments fail schema validation with 400", async () => {
    const { token } = await server.client.handshake();
    // wallet:pay requires `amount` (number) and `merchantId` (string).
    const res = await server.client.authPost<{ error: string; message: string }>(
      "/capability/execute",
      token,
      { capability: "wallet:pay", arguments: { amount: "twenty", merchantId: "m1" } },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_arguments");
    expect(res.body.message).toContain("amount");
  });
});