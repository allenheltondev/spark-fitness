export type LogFields = Record<string, unknown>;
export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const REDACTED = '[redacted]';
/** Credentials, identity and anything an athlete typed or measured. */
const SENSITIVE_KEY =
  /auth|token|secret|password|cookie|credential|cursor|email|name|phone|subject|^sub$|^pk$|gsi1pk|body|payload|data|profile|notes|feedback|mood|readiness|load|reps|effort/i;
const TOKEN_VALUE = /\bBearer\s+\S+|\bsparkmcp_\S+|\beyJ[\w-]+\.[\w-]*\.?[\w-]*/gi;

export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(TOKEN_VALUE, REDACTED).replace(/USER#[^#\s"]+/g, `USER#${REDACTED}`);
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 4) return '[truncated]';
  if (value instanceof Error) {
    return { type: value.name, message: redact(value.message), stack: redact(value.stack ?? '') };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1)]),
  );
}

/** One JSON object per line. Redaction happens here so no call site can forget it. */
export function createLogger(write: (line: string) => void = (line) => console.log(line)): Logger {
  const log = (level: string) => (message: string, fields: LogFields = {}) =>
    write(JSON.stringify({ ...(redact(fields) as LogFields), level, message: redact(message) }));
  return { info: log('info'), warn: log('warn'), error: log('error') };
}
