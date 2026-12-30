/** The MCP adapter. #11 mounts `createDevMcpHandler` beside the API's local server. */
export { createDevMcpHandler, startDevMcpServer, type DevMcpOptions, type DevMcpServer } from './dev/server';
export { createMcpHandler, MCP_PATH, METADATA_PATH, type McpHandlerOptions } from './http';
export { COACH_URI, SERVER_NAME } from './server';
export { TOOLS } from './tools';
