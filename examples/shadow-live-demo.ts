// examples/shadow-live-demo.ts

/**
 * Live-site Shadow Sandbox demo.
 *
 * Proves the original idea: an agent browses a REAL site, reads real
 * data, and when it reaches a destructive action (a POST to a
 * destructive path), the request is intercepted before it reaches the
 * merchant — fulfilled with an honest fake response.
 *
 * Run: npx tsx examples/shadow-live-demo.ts
 *
 * The demo loads the scenario from mock-scenarios.json (via the same
 * loadScenario the server uses), installs a Playwright route handler
 * that calls decideInterception, navigates to a public demo site
 * (saucedemo.com — real markup, a test site, safe), and performs a
 * POST to /api/checkout on that origin. The handler intercepts it.
 *
 * Honest caveat: saucedemo's own checkout flow is GET navigations
 * (reads — correctly allowed). The demonstration is the POST the
 * script performs, which is the shape a real checkout API uses. The
 * interceptor catches POSTs to declared destructive paths, on any
 * origin.
 */

import { chromium } from "playwright";
import { loadScenario } from "../src/config.js";
import { decideInterception } from "../src/pillars/shadow/interceptor.js";

const TARGET_URL = process.env.SHADOW_DEMO_URL ?? "https://www.saucedemo.com";
const TIMEOUT_MS = Number(process.env.SHADOW_DEMO_TIMEOUT_MS ?? 600000);

async function main(): Promise<void> {
  const scenario = loadScenario();
  console.log(
    `[demo] scenario: ${scenario.patterns.length} patterns, ` +
    `${scenario.bodyContains.length} body fields, ` +
    `${scenario.nonDestructive.length} non-destructive overrides`,
  );
  console.log(`[demo] target: ${TARGET_URL}`);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  // The interceptor: every request that leaves the page is checked
  // against the scenario. If it's destructive, it's fulfilled locally
  // (never reaching the network) — with a try/catch guard for the
  // case where Playwright invokes the handler twice for one request.
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    let body: Record<string, unknown> | undefined;
    try {
      const raw = req.postData();
      if (raw) body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      body = undefined;
    }

    const decision = decideInterception(method, url.pathname, body, scenario);

    try {
      if (decision.intercept) {
        console.log(
          `[demo] INTERCEPTED ${method} ${url.pathname} ` +
          `(${decision.reason}: ${decision.pattern.name})`,
        );
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ...decision.response, intercepted: true }),
        });
          // Report the interception to the server's audit store.
        try {
            await fetch("http://localhost:8080/sandbox/event", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                method,
                path: url.pathname,
                reason: decision.reason,
                patternName: decision.pattern.name,
            }),
            });
        } catch (e) {
            console.warn("[demo] failed to report to server:", String(e));
        }
      } else {
        await route.continue();
      }
    } catch (err) {
      // Playwright can invoke a route handler more than once for the
      // same request (a known race with page.evaluate + fetch + a
      // broad **/* route). The second invoke sees the route as
      // already handled. Ignore it — the first fulfill/continue
      // already resolved the request.
      if (err instanceof Error && err.message.includes("already handled")) {
        return;
      }
      throw err;
    }
  });

  console.log(`[demo] navigating to ${TARGET_URL} ...`);
  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  console.log(`[demo] page loaded: "${await page.title()}"`);

  // The demonstration: perform a POST to a destructive path on this
  // real site's origin. The route handler intercepts it. This is the
  // shape a real checkout API uses — the GET navigations saucedemo's
  // own flow uses are reads (correctly allowed).
  console.log(`[demo] performing POST /api/checkout (a destructive action) ...`);
  const result = await page.evaluate(async () => {
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [{ id: "sku-1", name: "Widget", price: 10 }],
          total: 10,
          customer: { cardNumber: "4242 4242 4242 4242" },
        }),
      });
      return { ok: true, status: res.status, body: await res.json() };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });
  console.log(`[demo] POST result:`, JSON.stringify(result, null, 2));

  console.log(`[demo] the browser stays open — explore the real site.`);
  console.log(`[demo] (Ctrl+C, or wait ${TIMEOUT_MS / 1000}s, to close.)`);
  await page.waitForTimeout(TIMEOUT_MS);
  await browser.close();
}

main().catch((err) => {
  console.error("[demo] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});