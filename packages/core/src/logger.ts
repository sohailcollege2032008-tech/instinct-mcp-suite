import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

const SECRET_KEY = /token|secret|password|api[_-]?key|authorization|cookie|session/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth]";
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 24 && /^[A-Za-z0-9_\-\.=]{32,}$/.test(value)) return "[redacted]";
  return value;
}

export function createLogger(opts: { level?: LogLevel; file?: string; base?: Record<string, unknown> } = {}): Logger {
  const level = opts.level ?? (process.env.INSTINCT_LOG_LEVEL as LogLevel) ?? "info";
  const write = (lvl: LogLevel, msg: string, meta?: Record<string, unknown>, base?: Record<string, unknown>) => {
    if (LEVELS[lvl] < LEVELS[level]) return;
    const line = { at: new Date().toISOString(), level: lvl, msg, ...(base ?? {}), ...(meta ? (redact(meta) as Record<string, unknown>) : {}) };
    // stdout is reserved for the MCP stdio transport, so logs go to stderr.
    process.stderr.write(JSON.stringify(line) + "\n");
    if (opts.file) {
      try {
        mkdirSync(dirname(opts.file), { recursive: true });
        appendFileSync(opts.file, JSON.stringify(line) + "\n");
      } catch {}
    }
  };
  const make = (base?: Record<string, unknown>): Logger => ({
    debug: (m, meta) => write("debug", m, meta, base),
    info: (m, meta) => write("info", m, meta, base),
    warn: (m, meta) => write("warn", m, meta, base),
    error: (m, meta) => write("error", m, meta, base),
    child: (fields) => make({ ...(base ?? {}), ...fields }),
  });
  return make(opts.base);
}
