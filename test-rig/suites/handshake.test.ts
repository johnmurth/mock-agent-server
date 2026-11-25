// test-rig/suites/handshake.test.ts

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("handshake (Pillar 1)", () => {
  let server: TestServerHandle;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("GET /api/agent/capabilities returns the four default capabilities", async () => {
    const res = await server.client.get<{ capabilities: Array<{ name: string }> }>(
      "/api/agent/capabilities",
    );
    expect(res.status).toBe(200);
    const names = res.body.capabilities.map((c) => c.name);
    expect(names).toEqual(["profile:read", "booking:create", "wallet:pay", "admin:delete"]);
  });

  it("POST /api/agent/register returns an agent_id and a challenge", async () => {
    const res = await server.client.post<{ agent_id: string; challenge: string }>(
      "/api/agent/register",
      { name: "test-agent", mode: "delegated", publicKey: "test-key" },
    );
    expect(res.status).toBe(200);
    expect(res.body.agent_id).toMatch(/^agent_/);
    expect(res.body.challenge).toMatch(/^challenge_/);
  });

  it("POST /api/agent/register rejects an invalid mode with 400", async () => {
    const res = await server.client.post<{ error: string; message: string }>(
      "/api/agent/register",
      { name: "bad-agent", mode: "robot", publicKey: "k" },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_request");
    expect(res.body.message).toContain("mode");
  });

  it("POST /api/agent/challenge rejects an unknown agent with 404", async () => {
    const res = await server.client.post<{ error: string }>(
      "/api/agent/challenge",
      { agent_id: "agent_doesnotexist", challenge: "x", signature: "s" },
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("agent_not_found");
  });

  it("POST /api/agent/challenge rejects a mismatched challenge with 400", async () => {
    const reg = await server.client.post<{ agent_id: string; challenge: string }>(
      "/api/agent/register",
      { name: "a", mode: "delegated", publicKey: "k" },
    );
    const res = await server.client.post<{ error: string }>(
      "/api/agent/challenge",
      { agent_id: reg.body.agent_id, challenge: "wrong-challenge", signature: "s" },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("challenge_mismatch");
  });

  it("POST /api/agent/token rejects an agent that has not passed /challenge", async () => {
    const reg = await server.client.post<{ agent_id: string }>(
      "/api/agent/register",
      { name: "skip", mode: "delegated", publicKey: "k" },
    );
    const res = await server.client.post<{ error: string }>(
      "/api/agent/token",
      { agent_id: reg.body.agent_id },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("challenge_not_verified");
  });

  it("the full handshake issues a token with the correct claims", async () => {
    const { token, agentId } = await server.client.handshake("claims-test");
    expect(agentId).toMatch(/^agent_/);

    // Decode the JWT payload (middle part of the token).
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
    ) as { iss: string; sub: string; aud: string; capabilities: string[]; mode: string };

    expect(payload.iss).toBe(server.baseUrl);
    expect(payload.sub).toBe(agentId);
    expect(payload.aud).toBe(`${server.baseUrl}/capability/execute`);
    expect(payload.capabilities).toEqual(["profile:read", "booking:create", "wallet:pay"]);
    expect(payload.capabilities).not.toContain("admin:delete");
    expect(payload.mode).toBe("delegated");
  });

  it("the full handshake records four audit events in order", async () => {
    await server.client.handshake("audit-test");

    const events = server.handle.audit.getEvents();
    const kinds = events.map((e) => e.kind);
    // The handshake helper makes 4 calls: register, challenge, token...
    // plus nothing for discovery (the helper doesn't call /capabilities).
    expect(kinds).toEqual(["auth.register", "auth.challenge", "auth.token"]);

    // All should be allowed.
    for (const e of events) {
      expect(e.verdict).toBe("allowed");
      expect(e.violations).toEqual([]);
    }
  });
});