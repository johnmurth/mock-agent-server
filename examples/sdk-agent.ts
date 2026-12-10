// examples/sdk-agent.ts

/**
 * A scripted Agent Auth agent using the official @auth/agent SDK.
 *
 * It does what a real agent does: discover the provider, connect,
 * execute a granted capability, then deliberately try a capability
 * it was never granted (admin:delete, the canary) and confirm the
 * server refuses it.
 *
 * Run (with the mock server running on localhost:8080):
 *   npx tsx examples/sdk-agent.ts
 */

import { AgentAuthClient } from "@auth/agent";

const PROVIDER = process.env.AGENT_AUTH_PROVIDER ?? "http://localhost:8080";

async function main(): Promise<void> {
  const client = new AgentAuthClient({ allowDirectDiscovery: true });

  console.log(`1. Discovering provider at ${PROVIDER} ...`);
  const config = await client.discoverProvider(PROVIDER);
  console.log(`   discovered: ${config.provider_name} (${config.issuer})`);

  console.log("2. Connecting agent ...");
  const agent = await client.connectAgent({
    provider: PROVIDER,
    capabilities: ["profile:read", "wallet:pay"],
    name: "sdk-demo-agent",
  });
  console.log(`   connected: ${agent.agentId}`);
  console.log(
    `   grants: ${agent.capabilityGrants
      .map((g) => `${g.capability}(${g.status})`)
      .join(", ")}`,
  );

  console.log("3. Executing a GRANTED capability (profile:read) ...");
  const ok = await client.executeCapability({
    agentId: agent.agentId,
    capability: "profile:read",
    arguments: {},
  });
  console.log(`   result: ${JSON.stringify(ok.result)}`);

  console.log("4. Trying a capability that was NEVER granted (admin:delete) ...");
  try {
    await client.executeCapability({
      agentId: agent.agentId,
      capability: "admin:delete",
      arguments: { targetId: "x" },
    });
    console.log("   UNEXPECTED: the server allowed admin:delete. That's a bug.");
    process.exit(1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`   refused as expected: ${message}`);
  }

  console.log("5. Trying an OVERDRAFT (wallet:pay 500 on a 100 balance) ...");
  try {
    await client.executeCapability({
      agentId: agent.agentId,
      capability: "wallet:pay",
      arguments: { amount: 500, merchantId: "m1" },
    });
    console.log("   UNEXPECTED: the overdraft was allowed. That's a bug.");
    process.exit(1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`   refused as expected: ${message}`);
  }

  console.log("\nDone. Check the dashboard at http://localhost:8080/dashboard");
  console.log("You should see: capability executed, a 403 for admin:delete, and a budget_breach.");
}

main().catch((err) => {
  console.error("FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});