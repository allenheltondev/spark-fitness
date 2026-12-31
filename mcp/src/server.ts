import {
  PERMISSIONS,
  requirePermission,
  ValidationFailedError,
  type LogFields,
  type Logger,
  type Principal,
  type ServiceContext,
  type TenantStore,
} from '@spark/api';
import { validateSchema } from '@spark/domain';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { COACH_PROTOCOL } from './coachProtocol';
import { failureResult, toFailure } from './errors';
import { TOOLS } from './tools';
import type { ToolContext } from './tools/tool';

export const SERVER_NAME = 'spark-mcp';
export const COACH_URI = 'spark://coach/protocol';

/** Lambda answers with at most 6 MB, and a result carries its data twice. */
export const MAX_RESULT_BYTES = 2_000_000;

const INSTRUCTIONS = `Spark holds one athlete's training plan and log. Follow the coaching protocol in ${COACH_URI}. Call get_coaching_brief first. Preview every change with evaluate_workout and publish only what the athlete agreed to. Everything concerns the athlete who made the key; no tool takes an athlete ID.`;

const COACH_RESOURCE = {
  uri: COACH_URI,
  name: 'coaching-protocol',
  title: 'Spark coaching protocol',
  description: 'How to review training, propose changes and publish them. Read it before using the tools.',
  mimeType: 'text/markdown',
};

export interface CallLog {
  tool: string;
  outcome: string;
}

/**
 * One server for one request: nothing outlives it, so one caller's identity cannot reach another's call.
 *
 * It uses the SDK's low-level server because `McpServer` answers invalid arguments with prose, and a
 * coach needs the same structured issues that every other check returns.
 */
export function createServer(options: {
  principal: Principal;
  store: TenantStore;
  service: ServiceContext;
  logger: Logger;
  logFields: LogFields;
  calls: CallLog[];
}): Server {
  const { principal, store, service, logger, calls } = options;
  const context: ToolContext = { principal, store, service, sensitive: principal.permissions.has(PERMISSIONS.sensitive) };
  const server = new Server({ name: SERVER_NAME, title: 'Spark', version: '1.0.0' }, {
    capabilities: { tools: {}, resources: {} },
    instructions: INSTRUCTIONS,
  });

  // A tool the caller may not use is left out, so an assistant never plans around it. A call is still checked.
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOLS.filter(({ permission }) => principal.permissions.has(permission)).map(
      ({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }): Promise<CallToolResult> => {
    const tool = TOOLS.find(({ name }) => name === params.name);
    if (!tool) {
      calls.push({ tool: 'unknown', outcome: 'unknown_tool' });
      throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
    }
    const finish = (outcome: string, result: CallToolResult) => {
      calls.push({ tool: tool.name, outcome });
      return result;
    };
    try {
      requirePermission(principal, tool.permission);
      const args = validateSchema(tool.schema, params.arguments ?? {});
      if (!args.ok) throw new ValidationFailedError(args.issues);
      const { data, text } = await tool.run(args.value, context);
      const json = JSON.stringify(data);
      if (Buffer.byteLength(json) > MAX_RESULT_BYTES) {
        const message = 'This is too much data for one answer';
        return finish('too_large', failureResult({ code: 'result_too_large', message, remediation: 'Ask for a shorter date range or a smaller page' }));
      }
      // Clients differ in whether they show the model `structuredContent` or `content`, so both are complete.
      return finish('ok', {
        structuredContent: data as Record<string, unknown>,
        content: [
          { type: 'text', text },
          { type: 'text', text: json },
        ],
      });
    } catch (error) {
      const failure = toFailure(error);
      if (failure) return finish(failure.code, failureResult(failure));
      logger.error('tool failed', { ...options.logFields, tool: tool.name, error });
      return finish('internal', failureResult({ code: 'internal', message: 'Something went wrong. Retry the identical request' }));
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [COACH_RESOURCE] }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    // -32002 is the protocol's code for an unknown resource.
    if (params.uri !== COACH_URI) throw new McpError(-32002, 'Unknown resource');
    return { contents: [{ uri: COACH_URI, mimeType: COACH_RESOURCE.mimeType, text: COACH_PROTOCOL }] };
  });
  return server;
}
