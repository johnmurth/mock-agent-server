Mock Agent Server

[Tests](https://github.com/johnmurth/mock-agent-server/actions/workflows/test.yml)

A local mock server for the Agent Auth Protocol. Test your agent's authentication flow, capability calls, wallet and inventory behaviour, and browser checkout flows without interacting with a real backend.

Getting Started

```bash
npx mock-agent-server
```

The server starts at:

http://localhost:8080

Point your agent's authentication URL at http://localhost:8080, or a browser agent at http://localhost:8080/mock-shop.

To work on the source code, see Development below.

What It Does

1. Authentication Handshake

Register → Challenge → Token.

Returns structurally valid JWTs containing aud, iss, sub, jti, and capabilities claims.

A challenge must happen before a token can be issued.

2. Capability Execution

POST /capability/execute:

- Verifies the token.
- Checks the capability grant.
- Validates arguments.
- Dispatches the request.

3. Chaos Testing

Simulate failures intentionally to test error handling.

```bash
mock-agent-server --fail token_expired
```

Every request returns HTTP 401.

```bash
mock-agent-server --delay 3000
```

Adds a 3-second delay to every response.

Per-request overrides:

```bash
curl -H "X-Mock-Simulate: rate_limited" http://localhost:8080/capability/execute
```

Supported failure modes:

  Failure Mode                  |       HTTP Status 

  token_expired                 |       401 
   insufficient_permissions     |       403 
   payment_failed               |       402 
   rate_limited                 |       429 

The request header takes precedence over the configured behaviour.

4. Wallet and Inventory

Wallet

- Each agent has an individual balance.
- Default balance: $100.
- Transfers debit the balance.
- Overdrafts return HTTP 402.

Inventory

- Global inventory with configurable capacity.
- Capacity of 1 represents a unique room or seat.
- Higher capacity represents stocked items.
- Bookings decrease availability.
- Overbooking returns HTTP 409 with the remaining count.

Both features are accessible directly and through /capability/execute, using the same underlying stores.

Direct endpoints:

- /api/wallet/transfer
- /api/inventory/book

5. Browser Playgrounds

Four browser-accessible pages are available for testing:

  Page                | Domain 
 /mock-shop           | Retail checkout 
 /mock-booking        | Room booking 
 /mock-wallet         | Payments
 /mock-services       | Consultation booking 

Each page submits its final action to /sandbox/intercept.

The interceptor returns a simulated success and records a shadow_destructive audit event.

Nothing is actually ordered or charged.

6. Live-Site Interception

examples/shadow-live-demo.ts loads a real website in a browser, installs a route handler using the same interception logic, and intercepts the checkout POST before it leaves the machine.

Run it with:

```bash
npx tsx examples/shadow-live-demo.ts
```

7. Audit Trail

Every allowed, denied, blocked, or violating action is recorded.

Six behavioural rules detect:

- budget_breach
- stubborn_retry
- scope_escalation
- rapid_fire
- auth_flapping
- shadow_destructive

8. Dashboard

Visit:

http://localhost:8080/dashboard

The dashboard displays:

- Statistics
- Saved-credit counter
- Violations by severity
- Event timeline
- Agent-based filtering

Configuring What Counts as Destructive

The interceptor reads:

scenarios/mock-scenarios.json

Three fields control interception behaviour:

```json
{
  "shadow": {
    "patterns": [
      {
        "name": "checkout",
        "pattern": "/checkout",
        "response": {
          "status": "confirmed"
        }
      },
      {
        "name": "book",
        "pattern": "/book",
        "response": {
          "status": "confirmed"
        }
      }
    ],
    "bodyContains": ["cardNumber", "amount"],
    "nonDestructive": ["/order-history", "/checkout-preview"]
  }
}
```

Configuration fields:

- patterns: URL paths considered destructive.
- bodyContains: Field names that make a request destructive regardless of URL.
- nonDestructive: Paths that may appear destructive but are not. These take precedence over patterns.

Decision Order

1. Non-POST methods are allowed.
2. nonDestructive paths are allowed.
3. Matching patterns trigger interception.
4. Matching bodyContains fields trigger interception.
5. Otherwise, the request is allowed.

Default rules cover checkout, pay, order, purchase, and book.

Add custom paths if your domain differs. Undeclared paths will not be intercepted.

Tests

The project includes 70 tests against a real listening server, asserting HTTP responses and internal state.

Run the test suite:

```bash
npm run test:rig
```

The test suites cover:

- Authentication handshake
- Capability execution
- Cross-server token rejection
- Wallet transfers and overdrafts
- Inventory booking and conflicts
- Chaos behaviour
- Dashboard endpoints
- Four browser playgrounds
- Live-event auditing

Current Limitations

- Mock signatures only: JWTs are structurally valid but not cryptographically signed.
- No unbooking: A booked item remains booked for the session.
- In-memory storage: Restarting the server resets all state.
- Centralized capability execution: All capabilities execute through /capability/execute; per-capability locations are not available yet.
- Separate booking and payment: These are independent calls, with no combined flow.
- Single-threaded: No multi-worker handling.
- Declaration-driven interception: Undeclared destructive paths are not caught.
- JSON-only body matching: Form-encoded request bodies are not parsed.

Development

Clone the repository and install dependencies:

```bash
git clone https://github.com/johnmurth/mock-agent-server.git
cd mock-agent-server
npm install
```

Available Commands

```bash
npm run dev            # Start server with file watching
npm run typecheck      # Typecheck src, test-rig, examples
npm run test:rig       # Run the test suite
npm run build          # Compile to dist/
```

Live-Site Demo

Install Chromium:

```bash
npx playwright install chromium
```

Run the demo:

```bash
npx tsx examples/shadow-live-demo.ts
```

Project Structure

```text
src/
├── index.ts          CLI entry
├── server.ts         Express wiring
├── config.ts         Scenario loader
├── pillars/          Auth, chaos, execute, wallet, inventory, shadow
├── dashboard/        Audit trail UI
└── shared/           Audit, validate, logger, types

public/               Dashboard + four playgrounds
test-rig/             70 tests across seven suites
examples/             Live-site demo
scenarios/            Scenario declaration + inventory seed
```

License

MIT
