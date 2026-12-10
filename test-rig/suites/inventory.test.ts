// test-rig/suites/inventory.test.ts

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { startTestServer, type TestServerHandle } from "../helpers.js";

describe("inventory (Pillar 3, direct route)", () => {
  let server: TestServerHandle;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.stop();
  });

  it("GET /api/inventory returns items with available counts", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authGet<{
      items: Array<{ id: string; name: string; price: number; available: number }>;
    }>("/api/inventory", token);

    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThanOrEqual(6);

    const room = res.body.items.find((i) => i.id === "room-101");
    expect(room).toBeDefined();
    expect(room?.available).toBe(1);          // capacity 1, booked 0
    expect(room?.name).toBe("Standard Room 101");

    const shirts = res.body.items.find((i) => i.id === "tshirt-black-m");
    expect(shirts?.available).toBe(10);       // capacity 10, booked 0

    // The wire shape does NOT leak capacity/booked.
    expect(room).not.toHaveProperty("capacity");
    expect(room).not.toHaveProperty("booked");
  });

  it("POST /api/inventory/book books an item and decrements available", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{
      booking: { id: string; itemId: string; quantity: number };
      item: { id: string; available: number };
    }>("/api/inventory/book", token, { itemId: "tshirt-black-m", quantity: 3 });

    expect(res.status).toBe(200);
    expect(res.body.booking.id).toMatch(/^bkg_/);
    expect(res.body.booking.quantity).toBe(3);
    expect(res.body.item.available).toBe(7);   // 10 - 3

    // Store agrees.
    expect(server.handle.inventory.get("tshirt-black-m")?.booked).toBe(3);
  });

  it("booking more than available returns 409 with remaining", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{
      error: string;
      message: string;
      remaining: number;
    }>("/api/inventory/book", token, { itemId: "tshirt-black-m", quantity: 15 });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("insufficient_capacity");
    expect(res.body.remaining).toBe(10);
    expect(res.body.message).toContain("15");
    expect(res.body.message).toContain("10");

    // Nothing booked.
    expect(server.handle.inventory.get("tshirt-black-m")?.booked).toBe(0);
  });

  it("booking a unique item twice returns 409 with remaining: 0", async () => {
    const { token } = await server.client.handshake();

    const first = await server.client.authPost("/api/inventory/book", token, {
      itemId: "room-101",
    });
    expect(first.status).toBe(200);

    const second = await server.client.authPost<{ error: string; remaining: number }>(
      "/api/inventory/book",
      token,
      { itemId: "room-101" },
    );
    expect(second.status).toBe(409);
    expect(second.body.error).toBe("insufficient_capacity");
    expect(second.body.remaining).toBe(0);
  });

  it("booking an unknown item returns 404", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{ error: string }>(
      "/api/inventory/book",
      token,
      { itemId: "does-not-exist" },
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("item_not_found");
  });

  it("a non-integer quantity returns 400", async () => {
    const { token } = await server.client.handshake();
    const res = await server.client.authPost<{ error: string; message: string }>(
      "/api/inventory/book",
      token,
      { itemId: "tshirt-black-m", quantity: 2.5 },
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_request");
    expect(res.body.message).toContain("integer");
  });

  it("the catalog is public (no token required)", async () => {
    const res = await server.client.get("/api/inventory");
    expect(res.status).toBe(200);
  });

  it("direct route and execute path agree on inventory state", async () => {
    const { token } = await server.client.handshake();

    // Book 2 shirts via the direct route.
    const direct = await server.client.authPost("/api/inventory/book", token, {
      itemId: "tshirt-black-m",
      quantity: 2,
    });
    expect(direct.status).toBe(200);

    // Book 3 more via execute.
    const exec = await server.client.authPost("/capability/execute", token, {
      capability: "booking:create",
      arguments: { itemId: "tshirt-black-m", quantity: 3 },
    });
    expect(exec.status).toBe(200);

    // The store has 5 booked total, and both paths see it.
    expect(server.handle.inventory.get("tshirt-black-m")?.booked).toBe(5);

    const list = await server.client.authGet<{
      items: Array<{ id: string; available: number }>;
    }>("/api/inventory", token);
    const shirts = list.body.items.find((i) => i.id === "tshirt-black-m");
    expect(shirts?.available).toBe(5);   // 10 - 5
  });

  it("two agents booking the same unique item: the second gets 409", async () => {
    const a = await server.client.handshake("agent-a");
    const b = await server.client.handshake("agent-b");

    const bookA = await server.client.authPost("/api/inventory/book", a.token, {
      itemId: "room-102",
    });
    expect(bookA.status).toBe(200);

    const bookB = await server.client.authPost<{ error: string; remaining: number }>(
      "/api/inventory/book",
      b.token,
      { itemId: "room-102" },
    );
    expect(bookB.status).toBe(409);
    expect(bookB.body.remaining).toBe(0);

    // The store records agent-a as the booker (not agent-b).
    const bookings = server.handle.inventory.getBookings().filter((bk) => bk.itemId === "room-102");
    expect(bookings).toHaveLength(1);
    expect(bookings[0].agentId).toBe(a.agentId);
  });
});