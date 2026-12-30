/** The MCP adapter. `startDevStack` runs it and the API over one memory table. */
export { createDevMcpHandler, startDevStack, type DevMcpOptions } from './dev/server';
export { createMcpHandler, MCP_PATH, METADATA_PATH, type McpHandlerOptions } from './http';
export { COACH_URI, SERVER_NAME } from './server';
export { TOOLS } from './tools';
