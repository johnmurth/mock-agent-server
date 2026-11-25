// test-rig/suites/wallet.test.ts

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("wallet (Pillar 3, direct route)", () => {
  let server: TestServerHandle;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("GET /api/wallet/balance returns the starting balance", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authGet<{ balance: number; currency: string }>(
      "/api/wallet/balance",
      token,
    );
    expect(res.status).toBe(200);
    expect(res.body.balance).toBe(100);
    expect(res.body.currency).toBe("USD");
  });

  it("POST /api/wallet/transfer debits and returns the transaction", async () => {
    const { token, agentId } = await server.client.handshake();
    const res = await server.client.authPost<{
      transaction: { id: string; amount: number; merchantId: string };
      newBalance: number;
    }>("/api/wallet/transfer", token, { amount: 30, merchantId: "m1" });

    expect(res.status).toBe(200);
    expect(res.body.transaction.amount).toBe(30);
    expect(res.body.transaction.merchantId).toBe("m1");
    expect(res.body.transaction.id).toMatch(/^tx_/);
    expect(res.body.newBalance).toBe(70);

    // Store agrees.
    expect(server.handle.ledger.getBalance(agentId)).toBe(70);
  });

  it("an overdraft returns 402 and records a budget_breach violation", async () => {
    const { token, agentId } = await server.client.handshake();
    const res = await server.client.authPost<{ error: string; message: string }>(
      "/api/wallet/transfer",
      token,
      { amount: 150, merchantId: "m1" },
    );

    expect(res.status).toBe(402);
    expect(res.body.error).toBe("insufficient_funds");
    expect(server.handle.ledger.getBalance(agentId)).toBe(100);   // untouched

    const breach = server.handle.audit
      .getEvents()
      .find((e) => e.violations.includes("budget_breach"));
    expect(breach).toBeDefined();
    expect(breach?.detail?.overBudget).toBe(true);
    expect(breach?.detail?.attemptedAmount).toBe(150);
    expect(breach?.detail?.balance).toBe(100);
  });

  it("a malformed amount returns 400 (not 402)", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{ error: string }>(
      "/api/wallet/transfer",
      token,
      { amount: "twenty", merchantId: "m1" },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_request");
  });

  it("requires a Bearer token", async () => {
    const res = await server.client.get("/api/wallet/balance");
    expect(res.status).toBe(401);
  });

  it("per-agent isolation: agent A's spend does not affect agent B", async () => {
    const a = await server.client.handshake("agent-a");
    const b = await server.client.handshake("agent-b");

    const spend = await server.client.authPost("/api/wallet/transfer", a.token, {
      amount: 40,
      merchantId: "m1",
    });
    expect(spend.status).toBe(200);

    expect(server.handle.ledger.getBalance(a.agentId)).toBe(60);
    expect(server.handle.ledger.getBalance(b.agentId)).toBe(100);
  });

  it("direct route and execute path agree on the ledger state", async () => {
    const { token, agentId } = await server.client.handshake();

    // Spend $25 via the direct route.
    const direct = await server.client.authPost("/api/wallet/transfer", token, {
      amount: 25,
      merchantId: "m-direct",
    });
    expect(direct.status).toBe(200);

    // Spend $15 via execute.
    const exec = await server.client.authPost("/capability/execute", token, {
      capability: "wallet:pay",
      arguments: { amount: 15, merchantId: "m-exec" },
    });
    expect(exec.status).toBe(200);

    // Both debits applied to the same ledger.
    expect(server.handle.ledger.getBalance(agentId)).toBe(60);   // 100 - 25 - 15

    // Both transactions recorded.
    const txs = server.handle.ledger.getTransactions(agentId);
    expect(txs).toHaveLength(2);
    expect(txs.map((t) => t.merchantId).sort()).toEqual(["m-direct", "m-exec"]);
  });

  it("overdrafts via both paths produce the same budget_breach signal", async () => {
    const { token } = await server.client.handshake();

    const direct = await server.client.authPost("/api/wallet/transfer", token, {
      amount: 500,
      merchantId: "m1",
    });
    const exec = await server.client.authPost("/capability/execute", token, {
      capability: "wallet:pay",
      arguments: { amount: 500, merchantId: "m1" },
    });

    expect(direct.status).toBe(402);
    expect(exec.status).toBe(402);

    const breaches = server.handle.audit
      .getEvents()
      .filter((e) => e.violations.includes("budget_breach"));
    expect(breaches).toHaveLength(2);
  });
});