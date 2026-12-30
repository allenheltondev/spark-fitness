import { z } from 'zod';
import { LoadSchema } from './load';

export const ValidationIssueSchema = z.strictObject({
  /** Such as `workouts[0].blocks[1].movements[0].sets[2].restSeconds`. Empty for the payload itself. */
  path: z.string(),
  /** Errors block publishing. Warnings need an explanation, not a fix. */
  severity: z.enum(['error', 'warning']),
  code: z.string(),
  message: z.string(),
  remediation: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

/**
 * Coaching advice about a proposed plan. An error means the athlete cannot do the set as written. Unlike
 * a `ValidationIssue`, it never stops a publish: the coach decides.
 */
export const PlanDiagnosticSchema = ValidationIssueSchema.extend({
  severity: z.enum(['error', 'warning', 'info']),
  /** The nearest load at or below the prescribed one that the equipment can make. */
  suggestedLoad: LoadSchema.optional(),
});
export type PlanDiagnostic = z.infer<typeof PlanDiagnosticSchema>;

export const hasErrors = (issues: readonly Pick<PlanDiagnostic, 'severity'>[]): boolean => issues.some(({ severity }) => severity === 'error');

/** `issues` holds only warnings when `ok` is true. */
export type ValidationResult<T> =
  | { ok: true; value: T; issues: ValidationIssue[] }
  | { ok: false; issues: ValidationIssue[] };

export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>(
    (out, key) => (typeof key === 'number' ? `${out}[${key}]` : out ? `${out}.${String(key)}` : String(key)),
    '',
  );
}

/** Convert schema failures. Messages describe the constraint and never echo the submitted value. */
export function issuesFromZodError(error: z.ZodError): ValidationIssue[] {
  return error.issues.flatMap((issue) => {
    const base = { path: formatPath(issue.path), severity: 'error' as const, message: issue.message };
    switch (issue.code) {
      case 'custom': {
        const params = (issue.params ?? {}) as { code?: string; remediation?: string };
        return [{ ...base, code: params.code ?? 'invalid', remediation: params.remediation ?? issue.message }];
      }
      case 'invalid_type':
        return [{ ...base, code: 'invalid_type', remediation: `Provide a value of type ${issue.expected}` }];
      case 'too_small':
        return [
          {
            ...base,
            code: 'too_small',
            remediation: `Use ${issue.inclusive === false ? 'more than' : 'at least'} ${issue.minimum}${sizeNoun(issue.origin)}`,
          },
        ];
      case 'too_big':
        return [
          {
            ...base,
            code: 'too_big',
            remediation: `Use ${issue.inclusive === false ? 'less than' : 'at most'} ${issue.maximum}${sizeNoun(issue.origin)}`,
          },
        ];
      case 'invalid_value':
        return [{ ...base, code: 'invalid_value', remediation: `Use one of: ${issue.values.map(String).join(', ')}` }];
      case 'unrecognized_keys':
        return issue.keys.map((key) => ({
          ...base,
          path: formatPath([...issue.path, key]),
          message: 'Unknown field',
          code: 'unknown_field',
          remediation: 'Remove the field or correct its name',
        }));
      case 'invalid_union':
        return [
          { ...base, code: 'invalid_union', remediation: 'Use one of the documented values for this discriminator' },
        ];
      default:
        return [{ ...base, code: issue.code, remediation: issue.message }];
    }
  });
}

function sizeNoun(origin: string): string {
  return origin === 'array' ? ' items' : origin === 'string' ? ' characters' : '';
}

/** Check shape only and report failures as issues. */
export function validateSchema<S extends z.ZodType>(schema: S, input: unknown): ValidationResult<z.output<S>> {
  const parsed = schema.safeParse(input);
  return parsed.success
    ? { ok: true, value: parsed.data, issues: [] }
    : { ok: false, issues: issuesFromZodError(parsed.error) };
}
