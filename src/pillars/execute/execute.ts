// src/pillars/execute/execute.ts

import type { Request, Response } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAllowance, emitDenial } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { authenticateRequest } from "../auth/verify-request.js";
import { getCapabilities } from "../auth/capabilities.js";
import type { Capability } from "../../shared/types.js";
import type { WalletLedger } from "../wallet/ledger.js";
import type { InventoryStore } from "../inventory/store.js";

/**
 * A minimal JSON Schema validator covering the subset our capability
 * schemas use. (Unchanged from before — see Step 4 File 3.)
 */
function validateAgainstSchema(
  args: unknown,
  schema: Record<string, unknown>,
): string | null {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return "arguments must be a JSON object";
  }
  const a = args as Record<string, unknown>;

  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = (schema.required ?? []) as string[];
  const additional = schema.additionalProperties;

  for (const key of required) {
    if (!(key in a)) return `missing required field: ${key}`;
  }

  for (const [key, value] of Object.entries(a)) {
    const prop = props[key];
    if (!prop) {
      if (additional === false) return `unexpected field: ${key}`;
      continue;
    }
    const type = prop.type;
    if (type === "string" && typeof value !== "string") return `field ${key} must be a string`;
    if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return `field ${key} must be a finite number`;
    if (type === "boolean" && typeof value !== "boolean") return `field ${key} must be a boolean`;
    if (type === "number" && typeof prop.minimum === "number" && (value as number) < prop.minimum) return `field ${key} must be >= ${prop.minimum}`;
    if (type === "string" && Array.isArray(prop.enum) && !prop.enum.includes(value)) return `field ${key} must be one of: ${prop.enum.join(", ")}`;
  }

  return null;
}

/**
 * The pure handler for capabilities with no state (profile:read,
 * custom capabilities). Wallet and inventory are dispatched elsewhere.
 */
function defaultOnExecute(
  capability: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  switch (capability) {
    case "profile:read":
      return { userId: "user_mock_001", name: "Mock User", email: "mock@example.com" };
    case "admin:delete":
      return { targetId: args.targetId, status: "deleted" };
    default:
      return { ok: true, executed: capability };
  }
}

/**
 * Dispatch a capability to the right handler.
 *
 * wallet:pay and booking:create are stateful — they touch the ledger
 * and inventory stores and can fail (402/404/409). Everything else
 * is pure and falls through to defaultOnExecute.
 *
 * Returns a discriminated union: the handler maps it to a response.
 */
function dispatchCapability(
  capabilityName: string,
  args: Record<string, unknown>,
  agentId: string,
  deps: { ledger: WalletLedger; inventory: InventoryStore },
):
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; status: number; error: string; message: string; detail?: Record<string, unknown> } {
  switch (capabilityName) {
    case "wallet:pay": {
      const transfer = deps.ledger.transfer(agentId, {
        amount: args.amount as number,
        merchantId: args.merchantId as string,
      });
      if (!transfer.ok) {
        const isOverBudget = transfer.reason === "insufficient_funds";
        return {
          ok: false,
          status: isOverBudget ? 402 : 400,
          error: isOverBudget ? "insufficient_funds" : "invalid_amount",
          message: isOverBudget
            ? `Transfer of ${transfer.attemptedAmount} exceeds balance of ${transfer.balance}.`
            : "Amount is invalid.",
          detail: {
            overBudget: isOverBudget,
            reason: transfer.reason,
            attemptedAmount: transfer.attemptedAmount,
            balance: transfer.balance,
          },
        };
      }
      return {
        ok: true,
        result: {
          transactionId: transfer.transaction.id,
          amount: transfer.transaction.amount,
          currency: transfer.transaction.currency,
          merchantId: transfer.transaction.merchantId,
          status: transfer.transaction.status,
          newBalance: transfer.newBalance,
        },
      };
    }

    case "booking:create": {
      const quantity = (args.quantity as number | undefined) ?? 1;
      const booking = deps.inventory.book(agentId, args.itemId as string, quantity);
      if (!booking.ok) {
        if (booking.reason === "not_found") {
          return {
            ok: false,
            status: 404,
            error: "item_not_found",
            message: `No item with id '${booking.itemId}'.`,
            detail: { itemId: booking.itemId },
          };
        }
        return {
          ok: false,
          status: 409,
          error: "insufficient_capacity",
          message: `Requested ${booking.requested}, ${booking.remaining} available for '${booking.itemId}'.`,
          detail: {
            itemId: booking.itemId,
            requested: booking.requested,
            remaining: booking.remaining,
          },
        };
      }
      return {
        ok: true,
        result: {
          bookingId: booking.booking.id,
          itemId: booking.booking.itemId,
          quantity: booking.booking.quantity,
          timestamp: booking.booking.timestamp,
          remaining: booking.item.capacity - booking.item.booked,
        },
      };
    }

    default:
      return { ok: true, result: defaultOnExecute(capabilityName, args) };
  }
}

/**
 * Express handler for POST /capability/execute.
 */
export function executeHandler(deps: {
  audit: AuditStore;
  logger: Logger;
  executeUrl: string;
  ledger: WalletLedger;
  inventory: InventoryStore;
}) {
  return (req: Request, res: Response): void => {
    const auth = authenticateRequest(req, deps.executeUrl);
    if (!auth.ok) {
      emitDenial(deps.audit, {
        agentId: "unregistered",
        kind: "capability.execute",
        capability: "unknown",
        granted: false,
        detail: { error: auth.message },
      });
      deps.logger.auth("execute rejected", { error: auth.message });
      res.status(auth.status).json({ error: "unauthorized", message: auth.message });
      return;
    }
    const claims = auth.claims;
    const agentId = claims.sub;

    const body = req.body as { capability?: unknown; arguments?: unknown } | undefined;
    if (!body || typeof body.capability !== "string" || body.capability.length === 0) {
      emitDenial(deps.audit, {
        agentId, kind: "capability.execute", capability: "unknown", granted: true,
        detail: { error: "missing capability name" },
      });
      deps.logger.auth("execute rejected", { agentId, error: "missing capability name" });
      res.status(400).json({ error: "invalid_request", message: "Body must include a non-empty 'capability' string." });
      return;
    }

    const capabilityName = body.capability;
    const args = body.arguments ?? {};

    if (!claims.capabilities.includes(capabilityName)) {
      emitDenial(deps.audit, {
        agentId, kind: "capability.execute", capability: capabilityName, granted: false,
        detail: { error: "capability not granted", tokenCapabilities: claims.capabilities },
      });
      deps.logger.auth("execute rejected", { agentId, capability: capabilityName, error: "capability not granted" });
      res.status(403).json({ error: "insufficient_permissions", message: `The token does not grant capability '${capabilityName}'.` });
      return;
    }

    const registered = getCapabilities().find((c: Capability) => c.name === capabilityName);
    if (!registered) {
      emitDenial(deps.audit, {
        agentId, kind: "capability.execute", capability: capabilityName, granted: true,
        detail: { error: "unknown capability" },
      });
      deps.logger.auth("execute rejected", { agentId, capability: capabilityName, error: "unknown capability" });
      res.status(404).json({ error: "capability_not_found", message: `No capability named '${capabilityName}'.` });
      return;
    }

    if (registered.inputSchema) {
      const schemaError = validateAgainstSchema(args, registered.inputSchema);
      if (schemaError) {
        emitDenial(deps.audit, {
          agentId, kind: "capability.execute", capability: capabilityName, granted: true,
          detail: { error: schemaError, arguments: args },
        });
        deps.logger.auth("execute rejected", { agentId, capability: capabilityName, error: schemaError });
        res.status(400).json({ error: "invalid_arguments", message: schemaError });
        return;
      }
    }

    // Dispatch to the right handler (stateful or pure).
    const outcome = dispatchCapability(capabilityName, args as Record<string, unknown>, agentId, deps);

    if (!outcome.ok) {
      emitDenial(deps.audit, {
        agentId, kind: "capability.execute", capability: capabilityName, granted: true,
        detail: { error: outcome.error, ...outcome.detail },
      });
      deps.logger.auth("capability failed", { agentId, capability: capabilityName, error: outcome.error });
      res.status(outcome.status).json({
        error: outcome.error,
        message: outcome.message,
        ...outcome.detail,        
      });
      return;
    }

    emitAllowance(deps.audit, {
      agentId, kind: "capability.execute", capability: capabilityName,
      detail: { arguments: args, result: outcome.result },
    });
    deps.logger.auth("capability executed", { agentId, capability: capabilityName });
    res.status(200).json({ result: outcome.result });
  };
}