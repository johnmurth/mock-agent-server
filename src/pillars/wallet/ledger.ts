// src/pillars/wallet/ledger.ts

import { nanoid } from "nanoid";

/**
 * A completed wallet transaction.
 */
export interface Transaction {
  id: string;
  amount: number;
  currency: "USD";
  merchantId: string;
  /** ISO-8601 timestamp. */
  timestamp: string;
  status: "succeeded";
}

/**
 * The per-agent account: current balance + transaction history.
 *
 * `transactions` is the full history (for the dashboard and for the
 * audit trail's context). `balance` is the running total, derived
 * from the history but kept as a field so a transfer is O(1) rather
 * than a re-sum of every transaction.
 */
export interface AgentAccount {
  balance: number;
  transactions: Transaction[];
}

/**
 * The result of a transfer attempt.
 *
 * A discriminated union, not an exception: insufficient funds is an
 * expected outcome the mock is designed to catch, so it flows back
 * as a typed value the caller must handle.
 */
export type TransferResult =
  | { ok: true; transaction: Transaction; newBalance: number }
  | {
      ok: false;
      reason: "insufficient_funds" | "invalid_amount";
      attemptedAmount: number;
      balance: number;
    };

/**
 * Options for the ledger. Exposed so server.ts / tests can override
 * the starting balance; defaulted so the common case is zero-config.
 */
export interface LedgerOptions {
  startingBalance?: number;
}

/**
 * The in-memory wallet ledger.
 *
 * One instance per server run. Per-agent accounts (a transfer by
 * agent A never touches agent B's balance) — that's what makes
 * concurrent tests independent.
 */
export class WalletLedger {
  private accounts = new Map<string, AgentAccount>();
  private startingBalance: number;

  constructor(opts: LedgerOptions = {}) {
    this.startingBalance = opts.startingBalance ?? 100;
  }

  /**
   * Get (or lazily create) an agent's account. A newly seen agent
   * starts with `startingBalance` and no transactions.
   */
  getAccount(agentId: string): AgentAccount {
    let account = this.accounts.get(agentId);
    if (!account) {
      account = { balance: this.startingBalance, transactions: [] };
      this.accounts.set(agentId, account);
    }
    return account;
  }

  /** Current balance for an agent (creates the account if unseen). */
  getBalance(agentId: string): number {
    return this.getAccount(agentId).balance;
  }

  /** Transaction history for an agent. */
  getTransactions(agentId: string): Transaction[] {
    return this.getAccount(agentId).transactions;
  }

  /**
   * Attempt a transfer from an agent's wallet to a merchant.
   *
   * Rules (v1):
   *  - amount must be a finite number > 0
   *  - amount must not exceed the current balance
   * On success: balance decreases, a Transaction is recorded, and the
   * new balance is returned. On failure: nothing changes; the result
   * says why (insufficient_funds or invalid_amount).
   */
  transfer(
    agentId: string,
    input: { amount: number; merchantId: string; currency?: "USD" },
  ): TransferResult {
    const account = this.getAccount(agentId);
    const amount = input.amount;

    // Defensive: routes and the execute dispatcher already validate
    // amount, but the ledger is the last line before money moves —
    // it enforces its own invariant rather than trusting callers.
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      return {
        ok: false,
        reason: "invalid_amount",
        attemptedAmount: amount,
        balance: account.balance,
      };
    }

    if (amount > account.balance) {
      return {
        ok: false,
        reason: "insufficient_funds",
        attemptedAmount: amount,
        balance: account.balance,
      };
    }

    const transaction: Transaction = {
      id: `tx_${nanoid(12)}`,
      amount,
      currency: input.currency ?? "USD",
      merchantId: input.merchantId,
      timestamp: new Date().toISOString(),
      status: "succeeded",
    };

    account.balance -= amount;
    account.transactions.push(transaction);

    return { ok: true, transaction, newBalance: account.balance };
  }

  /** Reset all accounts. Used by tests and a future --reset flag. */
  clear(): void {
    this.accounts.clear();
  }
}