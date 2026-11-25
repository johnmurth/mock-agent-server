// src/pillars/wallet/routes.ts

import type { Request, Response } from "express";
import { Router } from "express";
import type { AuditStore } from "../../shared/audit/store.js";
import { emitAllowance, emitDenial } from "../../shared/audit/emit.js";
import type { Logger } from "../../shared/logger.js";
import { authenticateRequest } from "../auth/verify-request.js";
import { isNumber, nonEmptyString, isObject } from "../../shared/validate.js";
import type { WalletLedger } from "./ledger.js";

/**
 * Build the wallet router.
 *
 * Registers:
 *   GET  /api/wallet/balance   — current balance for the authenticated agent
 *   POST /api/wallet/transfer  — attempt a transfer
 *
 * Both endpoints require a Bearer token whose aud matches `executeUrl`
 * (the same audience the execute endpoint uses). The agent id comes
 * from the token's sub claim — the wallet never trusts a body-supplied
 * agent id, because that would let one agent spend another's money.
 */
export function createWalletRouter(deps: {
  ledger: WalletLedger;
  audit: AuditStore;
  logger: Logger;
  executeUrl: string;
}): Router {
  const router = Router();

  // GET /api/wallet/balance
  router.get("/api/wallet/balance", (req: Request, res: Response): void => {
    const auth = authenticateRequest(req, deps.executeUrl);
    if (!auth.ok) {
      deps.logger.auth("wallet balance rejected", { error: auth.message });
      res.status(auth.status).json({ error: "unauthorized", message: auth.message });
      return;
    }

    const agentId = auth.claims.sub;
    const balance = deps.ledger.getBalance(agentId);

    deps.logger.wallet("balance read", { agentId, balance });
    res.status(200).json({ balance, currency: "USD" });
  });

  // POST /api/wallet/transfer
  router.post("/api/wallet/transfer", (req: Request, res: Response): void => {
    const auth = authenticateRequest(req, deps.executeUrl);
    if (!auth.ok) {
      deps.logger.auth("wallet transfer rejected", { error: auth.message });
      res.status(auth.status).json({ error: "unauthorized", message: auth.message });
      return;
    }

    const agentId = auth.claims.sub;
    const body = req.body;

    if (!isObject(body)) {
      res.status(400).json({ error: "invalid_request", message: "Body must be a JSON object." });
      return;
    }

    const amountCheck = isNumber(body.amount, "amount", { min: 0.01 });
    if (!amountCheck.ok) {
      emitDenial(deps.audit, {
        agentId,
        kind: "wallet.transfer",
        capability: "wallet:pay",
        granted: true,
        detail: { error: amountCheck.error },
      });
      deps.logger.wallet("transfer rejected", { agentId, error: amountCheck.error });
      res.status(400).json({ error: "invalid_request", message: amountCheck.error });
      return;
    }

    const merchantCheck = nonEmptyString(body.merchantId, "merchantId");
    if (!merchantCheck.ok) {
      emitDenial(deps.audit, {
        agentId,
        kind: "wallet.transfer",
        capability: "wallet:pay",
        granted: true,
        detail: { error: merchantCheck.error },
      });
      deps.logger.wallet("transfer rejected", { agentId, error: merchantCheck.error });
      res.status(400).json({ error: "invalid_request", message: merchantCheck.error });
      return;
    }

    const result = deps.ledger.transfer(agentId, {
      amount: amountCheck.value,
      merchantId: merchantCheck.value,
    });

    if (!result.ok) {
      // ── OPTION A'S HANDOFF ──
      // The ledger computed that this is insufficient funds; the
      // route translates that into `overBudget: true`, which is the
      // exact signal the audit store's budget_breach rule reads.
      // The audit store never sees a balance — it just sees the flag.
      const isOverBudget = result.reason === "insufficient_funds";

      emitDenial(deps.audit, {
        agentId,
        kind: "wallet.transfer",
        capability: "wallet:pay",
        granted: true,
        detail: {
          overBudget: isOverBudget,
          reason: result.reason,
          attemptedAmount: result.attemptedAmount,
          balance: result.balance,
        },
      });
      deps.logger.wallet("transfer failed", {
        agentId,
        reason: result.reason,
        attemptedAmount: result.attemptedAmount,
        balance: result.balance,
      });

      if (isOverBudget) {
        res.status(402).json({
          error: "insufficient_funds",
          message: `Transfer of ${result.attemptedAmount} exceeds balance of ${result.balance}.`,
        });
      } else {
        res.status(400).json({ error: "invalid_amount", message: "Amount is invalid." });
      }
      return;
    }

    emitAllowance(deps.audit, {
      agentId,
      kind: "wallet.transfer",
      capability: "wallet:pay",
      detail: {
        transactionId: result.transaction.id,
        amount: result.transaction.amount,
        merchantId: result.transaction.merchantId,
        newBalance: result.newBalance,
      },
    });
    deps.logger.wallet("transfer succeeded", {
      agentId,
      transactionId: result.transaction.id,
      amount: result.transaction.amount,
      newBalance: result.newBalance,
    });

    res.status(200).json({
      transaction: result.transaction,
      newBalance: result.newBalance,
    });
  });

  return router;
}