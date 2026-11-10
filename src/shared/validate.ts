// src/shared/validate.ts

/**
 * The result of a validation check.
 *
 * A discriminated union: callers check `ok` and TypeScript narrows
 * to the value branch or the error branch automatically.
 */
export type Validated<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/**
 * Is this a plain object (not null, not an array)?
 *
 * The `typeof null === "object"` gotcha and the array case are both
 * handled here, once — so no endpoint has to remember them.
 */
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Validate that a value is a non-empty string (whitespace-only rejected).
 *
 * @param field - the field name, used in the error message so the
 *   caller's response says "name must be a non-empty string" rather
 *   than "value must be a non-empty string".
 */
export function nonEmptyString(v: unknown, field: string): Validated<string> {
  if (typeof v !== "string" || v.trim().length === 0) {
    return { ok: false, error: `${field} must be a non-empty string` };
  }
  return { ok: true, value: v };
}

/**
 * Validate that a value is one of an allowed set of strings.
 * Narrows the return to the union of allowed literals.
 *
 * @param allowed - pass `["delegated", "autonomous"] as const` so the
 *   return type is `"delegated" | "autonomous"` rather than `string`.
 */
export function oneOf<T extends string>(
  v: unknown,
  allowed: readonly T[],
  field: string,
): Validated<T> {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    return { ok: false, error: `${field} must be one of: ${allowed.join(", ")}` };
  }
  return { ok: true, value: v as T };
}

/**
 * Validate that a value is a finite number, optionally bounded.
 * Rejects NaN and Infinity, which `typeof === "number"` lets through.
 */
export function isNumber(
  v: unknown,
  field: string,
  opts?: { min?: number; max?: number },
): Validated<number> {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return { ok: false, error: `${field} must be a finite number` };
  }
  if (opts?.min !== undefined && v < opts.min) {
    return { ok: false, error: `${field} must be >= ${opts.min}` };
  }
  if (opts?.max !== undefined && v > opts.max) {
    return { ok: false, error: `${field} must be <= ${opts.max}` };
  }
  return { ok: true, value: v };
}