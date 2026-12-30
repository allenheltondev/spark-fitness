/** Transport-neutral services, storage and identity. The HTTP and MCP adapters call the same code. */
export * from './errors';
export { createLogger, redact, type LogFields, type Logger } from './log';
export { ALL_PERMISSIONS, PERMISSIONS, requirePermission, type Permission, type Principal } from './auth/principal';
export {
  createAuthenticator,
  createCognitoVerifier,
  type Authenticate,
  type AuthRequest,
  type ClientKind,
  type TokenVerifier,
  type TrustedClient,
} from './auth/authenticator';
/** Tests and local development only. */
export {
  createLocalIssuer,
  LOCAL_APP_CLIENT_ID,
  LOCAL_CLIENTS,
  LOCAL_COACH_CLIENT_ID,
  type LocalIssuer,
} from './auth/localIssuer';
export { seedAthlete } from './dev/seed';
export type { Table } from './store/table';
export { createMemoryTable } from './store/memoryTable';
export { createDynamoTable } from './store/dynamoTable';
export { keys, ranges, type HistoryPosition, type KeyRange, type SortKey } from './store/keys';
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
export * from './services/records';
