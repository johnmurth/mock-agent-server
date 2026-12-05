// src/pillars/shadow/interceptor.ts

/**
 * A destructive-action pattern: a URL matcher plus the fake response
 * to return when a request matches.
 */
export interface DestructivePattern {
  name: string;
  pattern: RegExp;
  fakeResponse: Record<string, unknown>;
}

/**
 * The interception scenario — the developer's declaration of what's
 * destructive in their domain.
 *
 * Three levers, composable:
 *   - patterns:      URLs that are destructive (POST /checkout, /finalize)
 *   - bodyContains:  field names that mark a request destructive
 *                    regardless of URL (cardNumber, amount, charge)
 *   - nonDestructive: paths that look destructive but aren't
 *                    (explicit override; wins over patterns)
 */
export interface InterceptScenario {
  patterns: DestructivePattern[];
  bodyContains: string[];
  nonDestructive: string[];
}

/**
 * The default scenario: the four common checkout/payment paths, no
 * body-content matching, no explicit non-destructive overrides.
 *
 * A developer overrides this via mock-scenarios.json (or the
 * --shadow-destructive flag) to declare their domain's actual
 * destructive actions.
 */
export const DEFAULT_SCENARIO: InterceptScenario = {
  patterns: [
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
  ],
  bodyContains: [],
  nonDestructive: [],
};

/** Backward-compatible alias for the four default patterns. */
export const DEFAULT_DESTRUCTIVE_PATTERNS = DEFAULT_SCENARIO.patterns;

const DESTRUCTIVE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The result of an interception decision.
 */
export type InterceptDecision =
  | {
      intercept: true;
      reason: "pattern" | "body";
      pattern: DestructivePattern;
      response: Record<string, unknown>;
    }
  | { intercept: false };

/**
 * Should this request be intercepted?
 *
 * Order (first match wins):
 *   1. Read method          -> allow (never intercept GET/HEAD/OPTIONS)
 *   2. nonDestructive path  -> allow (explicit override beats patterns)
 *   3. patterns match       -> intercept (reason: "pattern")
 *   4. bodyContains field   -> intercept (reason: "body")
 *   5. otherwise            -> allow
 *
 * Pure function. No I/O, no globals. Testable without a browser.
 */
export function decideInterception(
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
  scenario: InterceptScenario = DEFAULT_SCENARIO,
): InterceptDecision {
  // 1. Reads are never destructive.
  if (!DESTRUCTIVE_METHODS.has(method.toUpperCase())) {
    return { intercept: false };
  }

  // 2. Explicit non-destructive override wins.
  for (const p of scenario.nonDestructive) {
    if (path === p) return { intercept: false };
  }

  // 3. URL pattern match.
  for (const pattern of scenario.patterns) {
    if (pattern.pattern.test(path)) {
      return {
        intercept: true,
        reason: "pattern",
        pattern,
        response: { ...pattern.fakeResponse, interceptedPath: path },
      };
    }
  }

  // 4. Body-content match.
  if (body && scenario.bodyContains.length > 0) {
    for (const field of scenario.bodyContains) {
      if (field in body) {
        // Synthesize a pattern-like response for the body match.
        const synthetic: DestructivePattern = {
          name: `body:${field}`,
          pattern: /.*/,
          fakeResponse: {
            status: "confirmed",
            message: `Intercepted by Mock Agent Server (body field '${field}'). No real action was performed.`,
          },
        };
        return {
          intercept: true,
          reason: "body",
          pattern: synthetic,
          response: { ...synthetic.fakeResponse, interceptedPath: path, matchedBodyField: field },
        };
      }
    }
  }

  // 5. Nothing matched — allow.
  return { intercept: false };
}