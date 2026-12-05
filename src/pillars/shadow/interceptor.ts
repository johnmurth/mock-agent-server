// src/pillars/shadow/interceptor.ts

/**
 * A destructive-action pattern: a URL matcher plus the fake response
 * to return when a request matches.
 *
 * Why regexes and not simple substrings? Because "/checkout" would
 * match "/checkout-history" (a read) — we want word-ish boundaries.
 * The regexes below use \b to anchor, so "/checkout" matches
 * "/api/checkout" and "/checkout/confirm" but not "/checkouts".
 */
export interface DestructivePattern {
  /** Human-readable name, used in audit detail and logs. */
  name: string;
  /** Regex matched against the request path (not the full URL). */
  pattern: RegExp;
  /** The fake response body to return on a match. */
  fakeResponse: Record<string, unknown>;
}

/**
 * The default destructive patterns.
 *
 * These cover the four URL shapes a checkout/payment flow uses:
 *   /checkout, /pay, /order, /purchase
 * Each is a POST/PUT/PATCH/DELETE to one of those paths (GETs are
 * reads and are never intercepted).
 *
 * V1 limitation: URL-pattern matching is a heuristic. A site that
 * calls its checkout endpoint "/finalize" wouldn't be caught. V2
 * could add body-content checks (e.g. a card number) as a second
 * signal. Documented, not built.
 */
export const DEFAULT_DESTRUCTIVE_PATTERNS: DestructivePattern[] = [
  {
    name: "checkout",
    pattern: /\/checkout\b/i,
    fakeResponse: {
      status: "confirmed",
      orderId: "mock-order-001",
      message: "Intercepted by Mock Agent Server. No real order was placed.",
    },
  },
  {
    name: "pay",
    pattern: /\/pay\b/i,
    fakeResponse: {
      status: "succeeded",
      transactionId: "mock-tx-001",
      message: "Intercepted by Mock Agent Server. No real payment was made.",
    },
  },
  {
    name: "order",
    pattern: /\/order\b/i,
    fakeResponse: {
      status: "confirmed",
      orderId: "mock-order-002",
      message: "Intercepted by Mock Agent Server. No real order was placed.",
    },
  },
  {
    name: "purchase",
    pattern: /\/purchase\b/i,
    fakeResponse: {
      status: "confirmed",
      purchaseId: "mock-purchase-001",
      message: "Intercepted by Mock Agent Server. No real purchase was made.",
    },
  },
];

/**
 * Methods that can be destructive. GET (and HEAD/OPTIONS) are reads
 * and never intercepted — a GET to "/checkout" is looking at the
 * checkout page, not completing a purchase.
 */
const DESTRUCTIVE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The result of an interception decision.
 *
 * A discriminated union: the caller checks `intercept` and then has
 * either the pattern + response, or nothing to do.
 */
export type InterceptDecision =
  | {
      intercept: true;
      pattern: DestructivePattern;
      response: Record<string, unknown>;
    }
  | { intercept: false };

/**
 * Should this request be intercepted?
 *
 * Intercepts when BOTH:
 *   - the method is destructive (POST/PUT/PATCH/DELETE), AND
 *   - the path matches one of the patterns.
 *
 * Returns the decision, including the fake response on a match.
 * Pure function — no I/O, no globals. Testable without a browser.
 */
export function decideInterception(
  method: string,
  path: string,
  patterns: DestructivePattern[] = DEFAULT_DESTRUCTIVE_PATTERNS,
): InterceptDecision {
  if (!DESTRUCTIVE_METHODS.has(method.toUpperCase())) {
    return { intercept: false };
  }
  for (const pattern of patterns) {
    if (pattern.pattern.test(path)) {
      return {
        intercept: true,
        pattern,
        response: {
          ...pattern.fakeResponse,
          // Echo the matched path so the agent can correlate.
          interceptedPath: path,
        },
      };
    }
  }
  return { intercept: false };
}