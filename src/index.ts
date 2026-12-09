#!/usr/bin/env node
// src/index.ts

import { Command } from "commander";
import { createServer } from "./server.js";
import type { LogLevel } from "./shared/logger.js";
import { CHAOS_MODES, type ChaosMode } from "./pillars/chaos/chaos.js";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };
const VERSION = pkg.version;

/**
 * Valid log levels, used to validate --log-level before passing it on.
 * Kept as a runtime array because commander validates user input at
 * runtime; the LogLevel type is the compile-time counterpart.
 */
const LOG_LEVELS: LogLevel[] = ["debug", "info", "warn", "error", "silent"];

/**
 * Parse an integer flag with a clear error on bad input.
 * Commander does not coerce types, so a typo like --port=abc would
 * otherwise reach createServer as the string "abc".
 */
function parseIntFlag(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${value}"`);
  }
  return n;
}

/**
 * Validate --fail against the known chaos modes. Same pattern as
 * the --log-level validator: the CLI is the user boundary, so
 * untrusted input is validated here, not deep in the server.
 */
function parseChaosMode(value: string): ChaosMode {
  if (!(CHAOS_MODES as readonly string[]).includes(value)) {
    throw new Error(`--fail must be one of: ${CHAOS_MODES.join(", ")}`);
  }
  return value as ChaosMode;
}

const program = new Command();

program
  .name("mock-agent-server")
  .description("Local mock server for the Agent Auth Protocol.")
  .version(VERSION)
  .option("-p, --port <port>", "port to listen on", (v) => parseIntFlag(v, "--port"), 8080)
  .option("-b, --base-url <url>", "override the base URL used in tokens (default: http://localhost:<port>)")
  .option(
    "-l, --log-level <level>",
    `log level: ${LOG_LEVELS.join(" | ")}`,
    (v) => {
      if (!LOG_LEVELS.includes(v as LogLevel)) {
        throw new Error(`--log-level must be one of: ${LOG_LEVELS.join(", ")}`);
      }
      return v as LogLevel;
    },
    "info" as LogLevel,
  )
  .option("--token-ttl <seconds>", "token lifetime in seconds", (v) => parseIntFlag(v, "--token-ttl"), 3600)
  .option(
    "--fail <mode>",
    `inject a session-wide failure on every request: ${CHAOS_MODES.join(" | ")}`,
    parseChaosMode,
  )
  .option("--delay <ms>", "delay every response by this many milliseconds", (v) => parseIntFlag(v, "--delay"), 0)
  .option("--wallet-balance <amount>", "starting wallet balance per agent (default: 100)", (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`--wallet-balance must be a non-negative number, got "${v}"`);
    }
    return n;
  })
  .option("--inventory-seed <path>", "path to the inventory seed JSON (default: scenarios/mock-inventory.json)")
  .action((opts: {
    port: number;
    baseUrl?: string;
    logLevel: LogLevel;
    tokenTtl: number;
    fail?: ChaosMode;
    delay: number;
    walletBalance: number;     
    inventorySeed?: string; 
  }) => {
    const { port, baseUrl, logLevel, tokenTtl, fail, delay, walletBalance, inventorySeed } = opts;

    const { app, logger, baseUrl: resolvedBaseUrl, executeUrl, chaosConfig } = createServer({
      port,
      baseUrl,
      logLevel,
      tokenTtlSeconds: tokenTtl,
      chaosFailMode: fail ?? null,
      chaosDelayMs: delay,
      walletStartingBalance: walletBalance,     
      inventorySeedPath: inventorySeed, 
    });

    const server = app.listen(port, () => {
      logger.info("mock-agent-server started");
      console.log("");
      console.log(`  mock-agent-server v${VERSION}`);
      console.log(`  base URL:    ${resolvedBaseUrl}`);
      console.log(`  execute URL: ${executeUrl}`);
      console.log(`  log level:   ${logLevel}`);
      if (chaosConfig.failMode || chaosConfig.delayMs > 0) {
        const parts: string[] = [];
        if (chaosConfig.failMode) parts.push(`fail=${chaosConfig.failMode}`);
        if (chaosConfig.delayMs > 0) parts.push(`delay=${chaosConfig.delayMs}ms`);
        console.log(`  chaos:       ${parts.join(" ")}`);
      } else {
        console.log(`  chaos:       none`);
      }
      console.log("");
      console.log(`  endpoints:`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/register`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/challenge`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/token`);
      console.log(`    GET  ${resolvedBaseUrl}/api/agent/capabilities`);
      console.log(`    POST ${resolvedBaseUrl}/capability/execute`);
      console.log(`    GET  ${resolvedBaseUrl}/capability/list`);
      console.log("");
      console.log(`  ready. press Ctrl+C to stop.`);
      console.log("");
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        logger.error(`port ${port} is already in use`, { port });
        console.error(`\n  Cannot start: port ${port} is already in use.`);
        console.error(`  Try: mock-agent-server --port <other-port>\n`);
        process.exit(1);
      }
      logger.error("server error", { message: err.message });
      process.exit(1);
    });

    const shutdown = (): void => {
      logger.info("shutting down");
      server.close(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program.parse(process.argv);