// src/config.ts

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  DEFAULT_SCENARIO,
  type InterceptScenario,
  type DestructivePattern,
} from "./pillars/shadow/interceptor.js";

/**
 * The shape of a pattern entry in mock-scenarios.json.
 * `pattern` is a string (JSON can't hold a RegExp); `response` is the
 * fake response body.
 */
interface ScenarioPatternEntry {
  name: string;
  pattern: string;
  response: Record<string, unknown>;
}

/**
 * The shape of the `shadow` section in mock-scenarios.json.
 */
interface ScenarioShadow {
  patterns?: ScenarioPatternEntry[];
  bodyContains?: string[];
  nonDestructive?: string[];
}

/**
 * The full mock-scenarios.json shape. Only `shadow` is defined today;
 * future sections (capabilities, chaos, wallet) slot in as siblings.
 */
interface ScenarioFile {
  shadow?: ScenarioShadow;
}

/**
 * Resolve the default path to mock-scenarios.json: project root /
 * scenarios / mock-scenarios.json. Same three-.. walk as the
 * inventory seed path (src/config.ts is two levels deep from root).
 */
export function defaultScenarioPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "scenarios", "mock-scenarios.json");
}

/**
 * Compile a pattern string from JSON into a RegExp.
 *
 * Appends \b so "/checkout" matches "/api/checkout" and
 * "/checkout/confirm" but not "/checkouts" — the same word-boundary
 * discipline as the code-defined defaults, applied automatically so
 * JSON authors don't have to remember it.
 *
 * Case-insensitive (/i) for the same reason.
 */
export function compilePattern(pattern: string): RegExp {
  // Escape regex special chars in the string so a path like
  // "/api/v1/order" doesn't have "." act as a wildcard. Only "/" and
  // "\\" and "." are escaped — the paths we accept are URL-ish.
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\b`, "i");
}

/**
 * Validate and compile a single pattern entry from JSON.
 * Throws with a clear message on a malformed entry — a bad scenario
 * file should fail loudly at startup, not silently produce a broken
 * interceptor.
 */
function compilePatternEntry(entry: ScenarioPatternEntry): DestructivePattern {
  if (typeof entry.name !== "string" || entry.name.length === 0) {
    throw new Error(`scenario pattern is missing a name: ${JSON.stringify(entry)}`);
  }
  if (typeof entry.pattern !== "string" || entry.pattern.length === 0) {
    throw new Error(`scenario pattern "${entry.name}" is missing a pattern string`);
  }
  if (typeof entry.response !== "object" || entry.response === null) {
    throw new Error(`scenario pattern "${entry.name}" is missing a response object`);
  }
  return {
    name: entry.name,
    pattern: compilePattern(entry.pattern),
    fakeResponse: entry.response,
  };
}

/**
 * Load the interception scenario from mock-scenarios.json.
 *
 * Falls back to DEFAULT_SCENARIO when:
 *   - the file doesn't exist (a fresh install without a scenario file)
 *   - the file has no `shadow` section
 *
 * Throws when the file exists but is malformed (bad JSON, a pattern
 * without a name, etc.) — a broken config should fail at startup.
 *
 * @param path - path to the scenario file. Defaults to
 *   scenarios/mock-scenarios.json relative to the project root.
 *   Tests pass a fixture path.
 */
export function loadScenario(path: string = defaultScenarioPath()): InterceptScenario {
  if (!existsSync(path)) {
    return DEFAULT_SCENARIO;
  }

  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    throw new Error(`failed to read scenario file at ${path}: ${message}`);
  }

  let parsed: ScenarioFile;
  try {
    parsed = JSON.parse(raw) as ScenarioFile;
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    throw new Error(`failed to parse scenario file at ${path}: ${message}`);
  }

  const shadow = parsed.shadow;
  if (!shadow) {
    return DEFAULT_SCENARIO;
  }

  // Compile patterns (if any). An empty patterns array is valid — a
  // deployment that only uses body-content matching would have one.
  const patterns = (shadow.patterns ?? []).map(compilePatternEntry);

  // Validate bodyContains / nonDestructive are string arrays.
  const bodyContains = validateStringArray(shadow.bodyContains, "shadow.bodyContains");
  const nonDestructive = validateStringArray(shadow.nonDestructive, "shadow.nonDestructive");

  return { patterns, bodyContains, nonDestructive };
}

/**
 * Ensure a JSON value is a string array (or undefined -> []).
 */
function validateStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new Error(`scenario ${field} must be an array of strings`);
  }
  return value as string[];
}