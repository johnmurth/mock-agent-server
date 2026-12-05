Step 3 — the README. The full rewrite, now accurate about everything the project actually does.

Before the file, one honest note: **the README I gave you earlier (the long one) is now outdated.** It described Pillars 1–3 + dashboard, with "Pillar 4 in progress." **The project now has Pillar 4 complete** — four playgrounds and live-site interception. **This README reflects that.** It also **doesn't claim anything the project doesn't do.**

---

## The full `README.md`

**Replace the entire file** with this:

```markdown
# Mock Agent Server

> Stop burning LLM and cloud credits testing your web agents. Run this locally, for free.

A local, zero-config mock server for the **Agent Auth Protocol**. Test an AI agent's authentication, capability execution, wallet payments, inventory bookings, and browser-level checkout flows — against a real HTTP server, with no production credentials, no real transactions, and no API bills.

```bash
git clone https://github.com/johnmurth/mock-agent-server.git
cd mock-agent-server
npm install
npm run dev
# → running at http://localhost:8080
```

*(Once published to npm: `npx mock-agent-server`.)*

---

## The problem

Testing an agent that *does things* — registers, authenticates, spends money, books rooms, completes checkouts — is expensive and dangerous.

- **Expensive:** every debug loop against a live service burns tokens and cloud compute.
- **Dangerous:** letting an agent loose on a real checkout risks real charges, or a loop that buys fifty flights while you watch.
- **Slow:** setting up a production-like auth service, a database, and a real backend just to test "does my agent log in?" is hours of setup for a two-minute check.

Mock Agent Server is the sandbox: it speaks the Agent Auth Protocol, returns structurally valid responses, models stateful wallets and inventory, and gives browser agents real pages to practice on — **with every destructive action intercepted and recorded.**

---

## What it does

### 1. Agent Auth handshake

The full protocol: discovery → register → challenge → token. Structurally valid JWTs with the correct `aud`, `iss`, `sub`, `jti`, and `capabilities` claims. Sequencing enforced (challenge before token). A token minted for one server is rejected by another (the `aud` check the spec emphasizes).

### 2. Capability execution + chaos

`POST /capability/execute` verifies the token, checks the grant, validates arguments against the capability's schema, and dispatches. Chaos simulates the failures an agent must handle — per-session or per-request:

```bash
mock-agent-server --fail token_expired        # every request 401
mock-agent-server --delay 3000                # every response +3s
curl -H "X-Mock-Simulate: rate_limited" ...   # one request 429 + Retry-After
```

Four failure modes: `token_expired` (401), `insufficient_permissions` (403), `payment_failed` (402), `rate_limited` (429). Header beats config, so parallel tests each request their own failure.

### 3. Wallet & inventory

Real state, real arithmetic:

- **Wallet:** per-agent balance ($100 default), transfers that debit, `402` on overdraft. Every overdraft is tagged `budget_breach` in the audit.
- **Inventory:** global items with `capacity` (1 = unique room/seat, N = stocked shirts/unnumbered seats), bookings that decrement `available`, `409` on over-book with the remaining count.

Both have direct API routes (`/api/wallet/transfer`, `/api/inventory/book`) *and* go through `/capability/execute` — two entry points, one store, consistent behavior.

### 4. Four browser playgrounds

Real HTML pages a browser agent (Browser-Use, Playwright) can navigate, read, and act on. Each posts a destructive action to `/sandbox/intercept`, which fakes the success and records a `shadow_destructive` audit event.

| Playground | Domain | Action |
|---|---|---|
| `/mock-shop` | Retail | product grid → cart → checkout |
| `/mock-booking` | Rooms | dates → room → book |
| `/mock-wallet` | Payments | balance → amount → pay |
| `/mock-services` | Consultations | service → time slot → book |

**No real order, booking, or payment is ever made.** The fake responses are honest ("Intercepted by Mock Agent Server. No real order was placed.").

### 5. Live-site interception

The original idea: **an agent browses a real site, and its destructive POST is intercepted before it reaches the merchant.**

`examples/shadow-live-demo.ts` is a Playwright script that loads a real site (saucedemo.com), installs a route handler using the same `decideInterception` engine, and performs a POST to `/api/checkout`. The handler fulfills it with the fake response — **the real merchant never sees the request** — and reports it to the server's audit store.

```bash
npx tsx examples/shadow-live-demo.ts
# [demo] INTERCEPTED POST /api/checkout (pattern: checkout)
# [demo] POST result: { ..., "body": { "orderId": "mock-order-001", "intercepted": true } }
```

### 6. Audit trail + dashboard

Every action — allowed, denied, blocked, or violation — is recorded with provenance. Six violation rules fire on behavior patterns:

`budget_breach`, `stubborn_retry`, `scope_escalation`, `rapid_fire`, `auth_flapping`, `shadow_destructive`.

**`/dashboard`** renders it: stats, a **saved-budget counter**, the violation panel (color-coded by severity), and the event timeline. Filter by agent. Auto-refresh.

---

## The scenario declaration (test any domain)

The interceptor is **declaration-driven**, not heuristic-guessing. `scenarios/mock-scenarios.json` declares what's destructive in *your* domain, with three composable levers:

```json
{
  "shadow": {
    "patterns": [
      { "name": "checkout", "pattern": "/checkout", "response": { "status": "confirmed" } },
      { "name": "book", "pattern": "/book", "response": { "status": "confirmed" } },
      { "name": "finalize", "pattern": "/finalize", "response": { "status": "confirmed" } }
    ],
    "bodyContains": ["cardNumber", "amount"],
    "nonDestructive": ["/order-history", "/checkout-preview"]
  }
}
```

- **`patterns`** — URLs that are destructive (your site's actual checkout/booking/payment paths).
- **`bodyContains`** — field names that mark a request destructive regardless of URL (a `/finalize` with `cardNumber`).
- **`nonDestructive`** — paths that *look* destructive but aren't (`/order-history` matches `order` but is a read). **The override wins.**

**The decision order:** read method → allow; `nonDestructive` path → allow; `patterns` match → intercept; `bodyContains` field → intercept; else allow.

**This is how you test any domain without missing anything or false-positiving:** declare what's destructive, and the interceptor enforces it. The defaults (checkout/pay/order/purchase) are a starting point; the file is your domain's declaration.

---

## What's verified

The test rig runs **69 tests** against a real listening server, asserting on both HTTP responses **and** internal state (the audit store, the ledger, the inventory).

```bash
npm run test:rig
# → 69 passed
```

| Suite | Tests | Proves |
|---|---|---|
| `handshake` | 8 | discovery, register, challenge, token; sequencing; JWT claims (`aud` included) |
| `execute` | 8 | capability execution; grant check; schema validation; **cross-server `aud` rejection** |
| `wallet` | 8 | transfers, overdraft (402 + `budget_breach`), per-agent isolation, **direct route ↔ execute consistency** |
| `inventory` | 9 | listing, booking, over-book (409), unique double-book, **two-entry-point consistency**, per-agent attribution |
| `chaos` | 8 | `--fail`, `--delay`, `X-Mock-Simulate`, header > config, **short-circuit proven by absence of handler event** |
| `dashboard` | 7 | stats, saved-budget, violation counts, agent filter, rulebook |
| `shadow` | 21 | interceptor logic (patterns/body/non-destructive), four playgrounds serve + intercept, **live-event audit** |

The `execute` suite's `aud` test — a token minted for one server is rejected by another — is the security property the Agent Auth spec emphasizes.


---

## Status

**v0.1.0** — all five phases are implemented and verified (69 tests). Feature-complete for launch.

**Known v1 simplifications** (documented in code):

- No real cryptography (mock signatures; structurally valid JWTs, not signed ones).
- No unbooking (a booked item stays booked for the session).
- No persistence (in-memory; each restart is a clean slate).
- No per-capability `location` (all capabilities execute through `/capability/execute`).
- No combined book-and-pay (the agent calls both endpoints).
- No multi-worker concurrency (single-threaded Node).
- The interceptor is declaration-driven: **a destructive path you haven't declared won't be caught.** Add it to `mock-scenarios.json`.
- Body-content matching works for JSON bodies (not form-encoded).

---

## Development

```bash
git clone https://github.com/johnmurth/mock-agent-server.git
cd mock-agent-server
npm install

npm run dev            # start the server (tsx watch)
npm run typecheck      # tsc --noEmit (src + test-rig + examples)
npm run test:rig       # one-shot test run
npm run test:rig:watch # watch mode
npm run build          # compile to dist/
```

**Playwright (for the live-site demo):**

```bash
npx playwright install chromium   # one-time browser download
npx tsx examples/shadow-live-demo.ts
```

**Project layout:**

```
src/
├── index.ts              CLI entry (flags, banner, listen)
├── server.ts             Express wiring (stores, routers, chaos, dashboard, shadow)
├── config.ts             scenario loader (mock-scenarios.json)
├── pillars/
│   ├── auth/             Pillar 1: handshake
│   ├── chaos/            Pillar 2: failure injection
│   ├── execute/          Pillar 2: /capability/execute
│   ├── wallet/           Pillar 3: ledger + routes
│   ├── inventory/        Pillar 3: store + routes
│   └── shadow/           Pillar 4: interceptor + playground routes
├── dashboard/            audit trail UI + JSON endpoints
└── shared/               audit, validate, logger, types

public/
├── dashboard/            the dashboard UI
├── mock-shop/            retail playground
├── mock-booking/         room-booking playground
├── mock-wallet/          payment playground
└── mock-services/        consultation playground

test-rig/
├── helpers.ts            startTestServer + typed fetch client
└── suites/               69 tests across seven suites

examples/
└── shadow-live-demo.ts   live-site interception demo

scenarios/
├── mock-scenarios.json   destructive-action declaration
└── mock-inventory.json   inventory seed (6 items)
```

---

## License

MIT
