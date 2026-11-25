// test-rig/helpers.ts

import { createServer as createNetServer } from "node:net";
import type { Server } from "node:http";
import { createServer, type ServerHandle } from "../src/server.js";
import type { LogLevel } from "../src/shared/logger.js";
import type { ChaosMode } from "../src/pillars/chaos/chaos.js";

/**
 * Options for startTestServer. Everything is optional; the defaults
 * are chosen so a plain startTestServer() gives a clean, quiet,
 * chaos-free server on a random port.
 */
export interface TestServerOptions {
  /** Port to listen on. Default 0 (OS-assigned free port). */
  port?: number;
  /** Log level for the server's terminal output. Default "silent". */
  logLevel?: LogLevel;
  /** Session-wide chaos delay. Default 0. */
  chaosDelayMs?: number;
  /** Session-wide chaos fail mode. Default null. */
  chaosFailMode?: ChaosMode | null;
  /** Starting wallet balance per agent. Default 100. */
  walletStartingBalance?: number;
  /** Path to the inventory seed JSON. Default scenarios/mock-inventory.json. */
  inventorySeedPath?: string;
  /** Token TTL in seconds. Default 3600. */
  tokenTtlSeconds?: number;
}

/**
 * The result of a test's HTTP call. Shaped like a fetch Response but
 * with the body already parsed, so tests can assert on `status` and
 * `body` directly.
 */
export interface TestResponse<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

/**
 * The client handed to each test: thin fetch wrappers bound to the
 * server's base URL.
 */
export interface TestClient {
  baseUrl: string;
  get<T = unknown>(path: string, init?: { headers?: Record<string, string> }): Promise<TestResponse<T>>;
  post<T = unknown>(path: string, body?: unknown, init?: { headers?: Record<string, string> }): Promise<TestResponse<T>>;
  /** POST with a Bearer token for the given agent. */
  authPost<T = unknown>(path: string, token: string, body?: unknown, init?: { headers?: Record<string, string> }): Promise<TestResponse<T>>;
  /** GET with a Bearer token for the given agent. */
  authGet<T = unknown>(path: string, token: string, init?: { headers?: Record<string, string> }): Promise<TestResponse<T>>;
  /** Run the full handshake; returns the access token and the agent id. */
  handshake(name?: string): Promise<{ token: string; agentId: string }>;
}

export interface TestServerHandle {
  baseUrl: string;
  handle: ServerHandle;
  client: TestClient;
  /** Stop the listener. Safe to call more than once. */
  stop: () => Promise<void>;
}

/**
 * Find a free TCP port by opening a throwaway listener on port 0,
 * reading the assigned port, then closing it. Small race window, but
 * the standard Node idiom for "give me a free port" — good enough for
 * tests.
 */
function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.on("error", reject);
    srv.listen(0, () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") {
        srv.close();
        reject(new Error("could not determine a free port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

export async function startTestServer(opts: TestServerOptions = {}): Promise<TestServerHandle> {
  // Pick a concrete port BEFORE building the server, so the server's
  // baseUrl (and the token's iss/aud) match where it actually listens.
  const port = opts.port ?? (await findFreePort());
  const baseUrl = `http://127.0.0.1:${port}`;

  const handle = createServer({
    port,
    baseUrl,
    logLevel: opts.logLevel ?? "silent",
    chaosDelayMs: opts.chaosDelayMs ?? 0,
    chaosFailMode: opts.chaosFailMode ?? null,
    walletStartingBalance: opts.walletStartingBalance,
    inventorySeedPath: opts.inventorySeedPath,
    tokenTtlSeconds: opts.tokenTtlSeconds,
  });

  // Listen on the same port and wait for the listener to be ready.
  const server: Server = await new Promise((resolve, reject) => {
    const s = handle.app.listen(port, () => resolve(s));
    s.on("error", reject);
  });

  const client = makeClient(baseUrl);

  return {
    baseUrl,
    handle,
    client,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Build the fetch-wrapper client.
 */
function makeClient(baseUrl: string): TestClient {
  async function request<T>(
    method: string,
    path: string,
    body: unknown | undefined,
    headers: Record<string, string> | undefined,
  ): Promise<TestResponse<T>> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // Read the body as text first, so an empty body (e.g. 204) doesn't
    // throw in .json(); then parse if there's content.
    const text = await res.text();
    const parsed: unknown = text.length > 0 ? JSON.parse(text) : undefined;
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  return {
    baseUrl,
    get: (path, init) => request("GET", path, undefined, init?.headers),
    post: (path, body, init) => request("POST", path, body, init?.headers),
    authPost: (path, token, body, init) =>
      request("POST", path, body, { Authorization: `Bearer ${token}`, ...init?.headers }),
    authGet: (path, token, init) =>
      request("GET", path, undefined, { Authorization: `Bearer ${token}`, ...init?.headers }),
    handshake: async (name = "test-agent") => {
      // 1. Register
      const reg = await request<{ agent_id: string; challenge: string }>(
        "POST",
        "/api/agent/register",
        { name, mode: "delegated", publicKey: "test-key" },
        undefined,
      );
      if (reg.status !== 200) {
        throw new Error(`register failed: ${reg.status} ${JSON.stringify(reg.body)}`);
      }

      // 2. Challenge
      const ch = await request<{ verified: boolean }>(
        "POST",
        "/api/agent/challenge",
        { agent_id: reg.body.agent_id, challenge: reg.body.challenge, signature: "test-sig" },
        undefined,
      );
      if (ch.status !== 200) {
        throw new Error(`challenge failed: ${ch.status} ${JSON.stringify(ch.body)}`);
      }

      // 3. Token
      const tok = await request<{ access_token: string }>(
        "POST",
        "/api/agent/token",
        { agent_id: reg.body.agent_id },
        undefined,
      );
      if (tok.status !== 200) {
        throw new Error(`token failed: ${tok.status} ${JSON.stringify(tok.body)}`);
      }

      return { token: tok.body.access_token, agentId: reg.body.agent_id };
    },
  };
}