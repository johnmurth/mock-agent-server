#!/usr/bin/env node
// src/index.ts

import { Command } from "commander";
import { createServer } from "./server.js";
import type { LogLevel } from "./shared/logger.js";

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

const program = new Command();

program
  .name("mock-agent-server")
  .description("Local mock server for the Agent Auth Protocol.")
  .version("0.1.0")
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
  .action((opts: {
    port: number;
    baseUrl?: string;
    logLevel: LogLevel;
    tokenTtl: number;
  }) => {
    const { port, baseUrl, logLevel, tokenTtl } = opts;

    const { app, logger, baseUrl: resolvedBaseUrl, executeUrl } = createServer({
      port,
      baseUrl,
      logLevel,
      tokenTtlSeconds: tokenTtl,
    });

    const server = app.listen(port, () => {
      logger.info("mock-agent-server started");
      console.log("");
      console.log(`  mock-agent-server v0.1.0`);
      console.log(`  base URL:    ${resolvedBaseUrl}`);
      console.log(`  execute URL: ${executeUrl}`);
      console.log(`  log level:   ${logLevel}`);
      console.log("");
      console.log(`  endpoints:`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/register`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/challenge`);
      console.log(`    POST ${resolvedBaseUrl}/api/agent/token`);
      console.log(`    GET  ${resolvedBaseUrl}/api/agent/capabilities`);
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

    // Clean shutdown on Ctrl+C: close the listener and exit 0.
    const shutdown = (): void => {
      logger.info("shutting down");
      server.close(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program.parse(process.argv);