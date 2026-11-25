// src/pillars/inventory/routes.ts

import type { Request, Response } from "express";
import { Router } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAllowance, emitDenial } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { authenticateRequest } from "../auth/verify-request.js";
import { isNumber, nonEmptyString, isObject } from "../../shared/validate.js";
import type { InventoryStore, InventoryItem } from "./store.js";

/**
 * The agent-facing view of an item: identity, price, and how many
 * units are currently bookable. `capacity` and `booked` are internal
 * accounting; `available` is what the agent reads and acts on.
 */
function toWireItem(item: InventoryItem): {
  id: string;
  name: string;
  price: number;
  currency: "USD";
  available: number;
} {
  return {
    id: item.id,
    name: item.name,
    price: item.price,
    currency: item.currency,
    available: item.capacity - item.booked,
  };
}

/**
 * Build the inventory router.
 *
 * Registers:
 *   GET  /api/inventory       — list items with available counts
 *   POST /api/inventory/book  — book quantity units of an item
 *
 * Both require a Bearer token whose aud matches `executeUrl` (the
 * same audience the execute and wallet endpoints use). The booking
 * is attributed to the token's sub claim.
 */
export function createInventoryRouter(deps: {
  inventory: InventoryStore;
  audit: AuditStore;
  logger: Logger;
  executeUrl: string;
}): Router {
  const router = Router();

  // GET /api/inventory
  router.get("/api/inventory", (req: Request, res: Response): void => {
    const auth = authenticateRequest(req, deps.executeUrl);
    if (!auth.ok) {
      deps.logger.auth("inventory list rejected", { error: auth.message });
      res.status(auth.status).json({ error: "unauthorized", message: auth.message });
      return;
    }

    const items = deps.inventory.list().map(toWireItem);
    deps.logger.wallet("inventory listed", { count: items.length });
    res.status(200).json({ items });
  });

  // POST /api/inventory/book
  router.post("/api/inventory/book", (req: Request, res: Response): void => {
    const auth = authenticateRequest(req, deps.executeUrl);
    if (!auth.ok) {
      deps.logger.auth("inventory booking rejected", { error: auth.message });
      res.status(auth.status).json({ error: "unauthorized", message: auth.message });
      return;
    }

    const agentId = auth.claims.sub;
    const body = req.body;

    if (!isObject(body)) {
      res.status(400).json({ error: "invalid_request", message: "Body must be a JSON object." });
      return;
    }

    const itemIdCheck = nonEmptyString(body.itemId, "itemId");
    if (!itemIdCheck.ok) {
      emitDenial(deps.audit, {
        agentId,
        kind: "inventory.book",
        capability: "booking:create",
        granted: true,
        detail: { error: itemIdCheck.error },
      });
      deps.logger.wallet("booking rejected", { agentId, error: itemIdCheck.error });
      res.status(400).json({ error: "invalid_request", message: itemIdCheck.error });
      return;
    }

    // quantity is optional, defaults to 1, must be an integer >= 1.
    let quantity = 1;
    if (body.quantity !== undefined) {
      const qtyCheck = isNumber(body.quantity, "quantity", { min: 1 });
      if (!qtyCheck.ok) {
        emitDenial(deps.audit, {
          agentId,
          kind: "inventory.book",
          capability: "booking:create",
          granted: true,
          detail: { error: qtyCheck.error },
        });
        deps.logger.wallet("booking rejected", { agentId, error: qtyCheck.error });
        res.status(400).json({ error: "invalid_request", message: qtyCheck.error });
        return;
      }
      if (!Number.isInteger(qtyCheck.value)) {
        const msg = "quantity must be an integer";
        emitDenial(deps.audit, {
          agentId,
          kind: "inventory.book",
          capability: "booking:create",
          granted: true,
          detail: { error: msg },
        });
        deps.logger.wallet("booking rejected", { agentId, error: msg });
        res.status(400).json({ error: "invalid_request", message: msg });
        return;
      }
      quantity = qtyCheck.value;
    }

    const result = deps.inventory.book(agentId, itemIdCheck.value, quantity);

    if (!result.ok) {
      if (result.reason === "not_found") {
        emitDenial(deps.audit, {
          agentId,
          kind: "inventory.book",
          capability: "booking:create",
          granted: true,
          detail: { error: "item not found", itemId: result.itemId },
        });
        deps.logger.wallet("booking failed", { agentId, itemId: result.itemId, reason: "not_found" });
        res.status(404).json({
          error: "item_not_found",
          message: `No item with id '${result.itemId}'.`,
        });
        return;
      }

      // reason === "unavailable"
      emitDenial(deps.audit, {
        agentId,
        kind: "inventory.book",
        capability: "booking:create",
        granted: true,
        detail: {
          error: "insufficient capacity",
          itemId: result.itemId,
          requested: result.requested,
          remaining: result.remaining,
        },
      });
      deps.logger.wallet("booking failed", {
        agentId,
        itemId: result.itemId,
        reason: "unavailable",
        requested: result.requested,
        remaining: result.remaining,
      });
      res.status(409).json({
        error: "insufficient_capacity",
        message: `Requested ${result.requested}, ${result.remaining} available for '${result.itemId}'.`,
        remaining: result.remaining,
      });
      return;
    }

    // Success
    emitAllowance(deps.audit, {
      agentId,
      kind: "inventory.book",
      capability: "booking:create",
      detail: {
        bookingId: result.booking.id,
        itemId: result.booking.itemId,
        quantity: result.booking.quantity,
        remaining: result.item.capacity - result.item.booked,
      },
    });
    deps.logger.wallet("booking confirmed", {
      agentId,
      bookingId: result.booking.id,
      itemId: result.booking.itemId,
      quantity: result.booking.quantity,
      remaining: result.item.capacity - result.item.booked,
    });

    res.status(200).json({
      booking: {
        id: result.booking.id,
        itemId: result.booking.itemId,
        quantity: result.booking.quantity,
        timestamp: result.booking.timestamp,
      },
      item: toWireItem(result.item),
    });
  });

  return router;
}