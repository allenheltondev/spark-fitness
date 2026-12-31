/** Transport-neutral services, storage and identity. The HTTP and MCP adapters call the same code. */
export * from './errors';
export { createLogger, redact, type LogFields, type Logger } from './log';
export { actorOf, ALL_PERMISSIONS, PERMISSIONS, requirePermission, type Permission, type Principal } from './auth/principal';
export {
  createAuthenticator,
  createCognitoVerifier,
  type Authenticate,
  type AuthRequest,
  type ClientKind,
  type TokenVerifier,
  type TrustedClient,
} from './auth/authenticator';
export { createMcpKeyAuthenticator } from './auth/mcpKeys';
/** Tests and local development only. */
export {
  createLocalIssuer,
  LOCAL_APP_CLIENT_ID,
  LOCAL_CLIENTS,
  LOCAL_COACH_CLIENT_ID,
  type LocalIssuer,
} from './auth/localIssuer';
export { seedAthlete, seedDemo } from './dev/seed';
export { startDevServer, type DevRuntime, type DevServer, type DevServerOptions } from './dev/server';
export type { Table } from './store/table';
export { createMemoryTable, type MemoryTable } from './store/memoryTable';
export { createDynamoTable } from './store/dynamoTable';
export { keys, ranges, type HistoryPosition, type KeyRange, type SortKey, type TimelinePosition } from './store/keys';
export {
  createTenantStore,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type AthleteExport,
  type NewRecord,
  type Page,
  type PageOptions,
  type StoredRecord,
  type TenantStore,
  type TenantTransaction,
} from './store/tenantStore';
export * from './services/profile';
export * from './services/metrics';
export * from './services/mcpKeys';
export * from './services/records';
export type { ServiceContext } from './services/operations';
export * from './services/plan';
export * from './services/calendar';
export * from './services/sessions';
export * from './services/sessionReads';
export * from './services/sessionGhost';
export * from './services/coaching';
export * from './services/targets';
export * from './services/evaluation';
export * from './services/progress';
export { MAX_BODY_BYTES, type HttpHandler } from './http/router';
