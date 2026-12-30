import type { Principal, ServiceContext, TenantStore, Permission } from '@spark/api';
import type { PlanDiagnostic, ValidationIssue } from '@spark/domain';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

export interface ToolContext {
  principal: Principal;
  /** Already bound to the principal. */
  store: TenantStore;
  service: ServiceContext;
  /** Holds `spark/sensitive`. */
  sensitive: boolean;
}

export interface ToolOutput {
  data: object;
  /** One short paragraph or list for the reader. The JSON follows it. */
  text: string;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  /** In addition to `spark/read`, which every connection needs. */
  permission: Permission;
  annotations: ToolAnnotations;
  schema: z.ZodType;
  /** JSON Schema for discovery. */
  inputSchema: { type: 'object'; [key: string]: unknown };
  run: (args: unknown, context: ToolContext) => Promise<ToolOutput>;
}

export function defineTool<S extends z.ZodObject>(
  tool: Omit<Tool, 'schema' | 'inputSchema' | 'run'> & {
    schema: S;
    /** Shown in discovery where `schema` leaves a field to the service, which reports better issues. */
    advertised?: z.ZodObject;
    run: (args: z.output<S>, context: ToolContext) => Promise<ToolOutput>;
  },
): Tool {
  const { advertised, run, ...rest } = tool;
  return {
    ...rest,
    // A client puts every schema in the model's context, and `$ref` shrinks a phase to under half its size.
    inputSchema: z.toJSONSchema(advertised ?? tool.schema, { io: 'input', reused: 'ref' }) as Tool['inputSchema'],
    run: (args, context) => run(args as z.output<S>, context),
  };
}

/** Spark is a closed system, so nothing here reaches the open world. */
export const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Writes replace what was there. The operation ID makes a repeat harmless. */
export const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export const lines = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join('\n');
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
/** HTTP bodies wrap a change in `payload`. Tool arguments do not, so their paths start one level lower. */
export const argumentPaths = <T extends ValidationIssue | PlanDiagnostic>(issues: readonly T[]): T[] =>
  issues.map((issue) => ({ ...issue, path: issue.path.replace(/^payload\.?/, '') }));

export const issueLines = (issues: readonly (ValidationIssue | PlanDiagnostic)[]) =>
  issues.map(({ severity, path, message, remediation }) => `- ${severity} at ${path || 'the top level'}: ${message}. ${remediation}.`).join('\n');
