export type { Database, DatabaseTransaction, DatabaseOptions } from './Database';
export { InMemoryDatabase, createDatabase } from './Database';

export type { SupabaseClient, SupabaseClientOptions } from './SupabaseClient';
export { createSupabaseClient } from './SupabaseClient';
export { requireBackendSchema } from './backend-readiness';
export type { PersistedOrderItemRow, PersistedOrderRow } from './orders';
export { serializeOrderForSave, toOrderModel } from './orders';
export { isDuplicateProviderEventError, serializePaymentForInsert } from './payments';
