import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { AgentAuthClient } from "@auth/agent";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("SDK integration (@auth/agent)", () => {
  let server: TestServerHandle;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server.stop();
  });

  it("discovers, connects, and executes a capability", async () => {
    const client = new AgentAuthClient({ allowDirectDiscovery: true });

    const config = await client.discoverProvider(server.baseUrl);
    expect(config.issuer).toBe(server.baseUrl);

    const agent = await client.connectAgent({
      provider: server.baseUrl,
      capabilities: ["profile:read"],
      name: "sdk-test-agent",
    });
    expect(agent.agentId).toMatch(/^agent_/);
    expect(agent.capabilityGrants).toEqual(
      expect.arrayContaining([expect.objectContaining({ capability: "profile:read", status: "active" })]),
    );

    const result = await client.executeCapability({
      agentId: agent.agentId,
      capability: "profile:read",
      arguments: {},
    });
    expect(result.result).toEqual({
      userId: "user_mock_001",
      name: "Mock User",
      email: "mock@example.com",
    });
  });
});