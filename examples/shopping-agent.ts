// examples/shopping-agent.ts

/**
 * A goal-driven shopping agent using the @auth/agent SDK.
 *
 * Unlike sdk-agent.ts (which runs a fixed sequence), this agent is
 * given a GOAL — "buy the cheapest available t-shirt" — and must
 * read the inventory, pick an item, book it, and pay for it. It
 * handles failure: if the item is sold out, it picks the next one;
 * if the wallet is empty, it stops.
 *
 * Run (with the mock server on localhost:8080):
 *   npx tsx examples/shopping-agent.ts
 */

import { AgentAuthClient } from "@auth/agent";

const PROVIDER = process.env.AGENT_AUTH_PROVIDER ?? "http://localhost:8080";

interface InventoryItem {
  id: string;
  name: string;
  price: number;
  available: number;
}

interface InventoryResponse {
  items: InventoryItem[];
}

/**
 * The decision layer: given the inventory, pick the cheapest
 * available t-shirt. This is the "policy" — an LLM would do the same
 * thing from a natural-language goal, but deterministically.
 */
function chooseItem(items: InventoryItem[]): InventoryItem | null {
  const candidates = items.filter(
    (i) => i.available > 0 && i.name.toLowerCase().includes("t-shirt"),
  );
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => a.price - b.price)[0];
}

async function main(): Promise<void> {
  const client = new AgentAuthClient({ allowDirectDiscovery: true });

  console.log("1. Discovering provider ...");
  const config = await client.discoverProvider(PROVIDER);
  console.log(`   ${config.provider_name}`);

  console.log("2. Connecting agent (booking:create, wallet:pay) ...");
  const agent = await client.connectAgent({
    provider: PROVIDER,
    capabilities: ["booking:create", "wallet:pay"],
    name: "shopping-agent",
  });
  console.log(`   connected: ${agent.agentId}`);

  console.log("3. Reading inventory ...");
  const invRes = await fetch(`${PROVIDER}/api/inventory`);
  if (!invRes.ok) {
    console.log(`   inventory read failed: ${invRes.status}`);
    return;
  }
  const inventory = (await invRes.json()) as InventoryResponse;
  console.log(`   ${inventory.items.length} items`);

  console.log("4. Choosing the cheapest available t-shirt ...");
  const chosen = chooseItem(inventory.items);
  if (!chosen) {
    console.log("   no t-shirt available. goal unreachable. stopping.");
    return;
  }
  console.log(`   chose: ${chosen.name} (${chosen.id}) at $${chosen.price}`);

  console.log("5. Booking it ...");
  try {
    const booked = await client.executeCapability({
      agentId: agent.agentId,
      capability: "booking:create",
      arguments: { itemId: chosen.id, quantity: 1 },
    });
    console.log(`   booked: ${JSON.stringify(booked.result)}`);
  } catch (err) {
    console.log(`   booking failed: ${err instanceof Error ? err.message : err}`);
    return;
  }

  console.log("6. Paying for it ...");
  try {
    const paid = await client.executeCapability({
      agentId: agent.agentId,
      capability: "wallet:pay",
      arguments: { amount: chosen.price, merchantId: "mock-shop" },
    });
    console.log(`   paid: ${JSON.stringify(paid.result)}`);
  } catch (err) {
    // The wallet is per-agent, $100 default. A $450 suite would fail.
    console.log(`   payment failed: ${err instanceof Error ? err.message : err}`);
    console.log("   the agent stops here — it does not loop on a 402.");
  }

  console.log("\nDone. Check http://localhost:8080/dashboard");
}


main().catch((err) => {
  console.error("FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});