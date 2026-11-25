// src/shared/logger.ts

/**
 * Log levels, ordered from most verbose to most quiet.
 * "silent" disables all output (useful in tests and CI).
 */
export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

/**
 * Numeric ranks so we can compare levels: a message at level X
 * is printed only if X >= the configured threshold.
 */
const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

/**
 * ANSI color escape codes. These are the standard "escape sequences"
 * that terminals interpret as color instructions.
 */
const COLOR = {
  reset: "\x1b[0m",
  gray: "\x1b[90m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
  blue: "\x1b[34m",
} as const;

/**
 * Decide whether to emit color codes.
 * Disabled when NO_COLOR is set (a widely respected convention),
 * or when stdout isn't a TTY (i.e. piped to a file or CI).
 */
function colorEnabled(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(process.stdout.isTTY);
}

const useColor = colorEnabled();

/** Wrap text in an ANSI color if color is enabled. */
function paint(text: string, code: string): string {
  return useColor ? `${code}${text}${COLOR.reset}` : text;
}

/**
 * A logger instance: every method takes a message and optional
 * structured detail, prints one line, returns void.
 */
export interface Logger {
  debug(message: string, detail?: Record<string, unknown>): void;
  info(message: string, detail?: Record<string, unknown>): void;
  warn(message: string, detail?: Record<string, unknown>): void;
  error(message: string, detail?: Record<string, unknown>): void;
  /** A tagged logger scoped to a pillar, e.g. log.auth("registered"). */
  auth(message: string, detail?: Record<string, unknown>): void;
  inventory(message: string, detail?: Record<string, unknown>): void; 
  wallet(message: string, detail?: Record<string, unknown>): void;
  chaos(message: string, detail?: Record<string, unknown>): void;
  sandbox(message: string, detail?: Record<string, unknown>): void;
}

/**
 * Create a logger at the given threshold.
 *
 * @example
 *   const log = createLogger("info");
 *   log.info("server started");           // printed
 *   log.debug("deep detail");             // suppressed (debug < info)
 *   log.auth("agent registered");         // printed, tagged [AUTH]
 */
export function createLogger(level: LogLevel = "info"): Logger {
  const threshold = LEVEL_RANK[level];

  /**
   * The core emit function. Every method funnels through this.
   * - checks the level against the threshold
   * - formats an ISO timestamp
   * - paints a tag
   * - appends JSON detail if present
   */
  function emit(
    msgLevel: Exclude<LogLevel, "silent">,
    tag: string,
    tagColor: string,
    message: string,
    detail?: Record<string, unknown>,
  ): void {
    if (LEVEL_RANK[msgLevel] < threshold) return;

    const time = new Date().toISOString().slice(11, 19); // HH:MM:SS
    const stamp = paint(time, COLOR.gray);
    const label = paint(`[${tag}]`, tagColor);
    const suffix = detail ? " " + paint(JSON.stringify(detail), COLOR.gray) : "";

    // Route warn/error to stderr so they survive stdout redirection.
    const sink = msgLevel === "error" || msgLevel === "warn" ? console.error : console.log;
    sink(`${stamp} ${label} ${message}${suffix}`);
  }

  return {
    debug: (m, d) => emit("debug", "DEBUG", COLOR.gray, m, d),
    info: (m, d) => emit("info", "INFO", COLOR.blue, m, d),
    warn: (m, d) => emit("warn", "WARN", COLOR.yellow, m, d),
    error: (m, d) => emit("error", "ERROR", COLOR.red, m, d),
    auth: (m, d) => emit("info", "AUTH", COLOR.cyan, m, d),
    wallet: (m, d) => emit("info", "WALLET", COLOR.green, m, d),
  inventory: (m, d) => emit("info", "INVENTORY", COLOR.blue, m, d),
    chaos: (m, d) => emit("info", "CHAOS", COLOR.yellow, m, d),
    sandbox: (m, d) => emit("info", "SANDBOX", COLOR.magenta, m, d),
  };
}