import type { Scalar } from "@op-engineering/op-sqlite";

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Generates a compact collision-resistant local ID without external dependencies.
 */
export function generateLocalId(prefix = "loc"): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

export function toBool(value: Scalar | undefined): boolean {
  return value === 1 || value === true || value === "1";
}

export function toIntBool(value: boolean): number {
  return value ? 1 : 0;
}

export function toNullableString(value: Scalar | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export function toStringOrEmpty(value: Scalar | undefined): string {
  return typeof value === "string" ? value : "";
}

export function toNumber(value: Scalar | undefined, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

export function safeJsonParse<T>(raw: Scalar | undefined, fallback: T): T {
  if (typeof raw !== "string" || !raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Sanitizes a user query string into a safe FTS5 MATCH expression by quoting
 * each alphanumeric token and joining with implicit AND.
 */
export function buildFts5Query(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*]/g, "").trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return "";
  }
  return tokens.map((t) => `"${t}"*`).join(" ");
}
