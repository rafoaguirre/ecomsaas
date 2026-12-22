import stores from './dist/catalog.json' with { type: 'json' };
import { createHandler } from './worker.mjs';

// Keep the same image allowlist for the lifetime of this Worker version.
export default { fetch: createHandler(stores) };
