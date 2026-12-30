import { z } from 'zod';

/** Version stamped on every persisted or transported payload. */
export const SCHEMA_VERSION = 1;
export const SchemaVersionSchema = z.literal(SCHEMA_VERSION);

/** Stable record ID. `#` and `/` are excluded because storage keys and result references use them as delimiters. */
export const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'Expected 1-128 letters, digits, dot, underscore, colon or hyphen');
export type Id = z.infer<typeof IdSchema>;

/**
 * UTC instant, normalized to millisecond precision (`2026-01-05T17:00:00.000Z`) so that
 * parsed instants sort correctly as plain strings and in DynamoDB sort keys.
 */
export const InstantSchema = z.iso
  .datetime('Expected a UTC instant such as 2026-01-05T17:00:00.000Z')
  .overwrite((value) => {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? value : new Date(ms).toISOString();
  });
export type Instant = z.infer<typeof InstantSchema>;

/** Calendar date without a zone. Always YYYY-MM-DD, so string comparison is chronological. */
export const LocalDateSchema = z.iso.date('Expected a calendar date such as 2026-01-05');
export type LocalDate = z.infer<typeof LocalDateSchema>;

function isIanaZone(value: string): boolean {
  // Intl also accepts raw offsets ("+05:00") and legacy abbreviations, which carry no DST rules.
  if (value !== 'UTC' && !/^[A-Za-z]+\//.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const TimeZoneSchema = z.string().refine(isIanaZone, 'Expected an IANA time zone such as America/Chicago');
export type TimeZone = z.infer<typeof TimeZoneSchema>;

/** Revision of a stored record. The first stored version is 1. */
export const RevisionSchema = z.int().min(1);

export const NameSchema = z.string().min(1).max(120);
export const NoteSchema = z.string().min(1).max(1000);
/** A prescribed pause in seconds. Zero means move straight on. */
export const RestSecondsSchema = z.int().min(0).max(3600);

/** Attach a machine-readable code and remediation to a refinement failure; see `issuesFromZodError`. */
export function customIssue(code: string, message: string, remediation: string, path: PropertyKey[] = []) {
  return { code: 'custom' as const, message, path, params: { code, remediation } };
}
