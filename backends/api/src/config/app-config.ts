/**
 * Typed application configuration.
 *
 * Values are resolved once at startup via `preloadSecrets()` into
 * process.env, then available through NestJS `ConfigService`.
 */
export interface AppConfig {
  /** Supabase project URL. */
  readonly SUPABASE_URL: string;

  /** Supabase anonymous (public) key — used for client-side/RLS-aware queries. */
  readonly SUPABASE_ANON_KEY: string;

  /** Supabase service-role key — bypasses RLS, used for admin/server operations. */
  readonly SUPABASE_SERVICE_ROLE_KEY: string;

  /** Supabase JWT secret — used for local JWT verification in auth guard. */
  readonly SUPABASE_JWT_SECRET?: string;
  readonly SUPABASE_JWT_MODE?: 'jwks' | 'hs256';

  /** HTTP port for the API server. */
  readonly PORT: string;

  /** Stripe secret key — used for server-side Stripe API calls. */
  readonly STRIPE_SECRET_KEY: string;

  /** Stripe webhook signing secret — used to verify webhook signatures. */
  readonly STRIPE_WEBHOOK_SECRET?: string;
  readonly STRIPE_WEBHOOK_SECRET_FILE?: string;

  /** Redis connection URL (e.g. redis://localhost:6379). Optional — falls back to in-memory. */
  readonly REDIS_URL?: string;

  /** Redis host when not using REDIS_URL. @default 'localhost' */
  readonly REDIS_HOST?: string;

  /** Redis port when not using REDIS_URL. @default '6379' */
  readonly REDIS_PORT?: string;

  /** Redis password when not using REDIS_URL. */
  readonly REDIS_PASSWORD?: string;

  /** Whether Redis requires TLS when not using a rediss:// URL. */
  readonly REDIS_TLS?: string;

  /** Base64-encoded Redis server CA certificate for TLS endpoints. */
  readonly REDIS_CA_CERT_BASE64?: string;

  /** Bull Board admin username. @default 'admin' */
  readonly BULL_BOARD_USER?: string;

  /** Bull Board admin password. Without one the dashboard stays disabled. */
  readonly BULL_BOARD_PASSWORD?: string;

  /** Resend API key. Optional — falls back to console email sender. */
  readonly RESEND_API_KEY?: string;

  /** Default sender email address. @default 'noreply@ecomsaas.dev' */
  readonly EMAIL_FROM?: string;

  /** Default sender display name. @default 'EcomSaaS' */
  readonly EMAIL_FROM_NAME?: string;

  /** Expected Google service-account email allowed to invoke internal scheduled jobs. */
  readonly AUTOMATION_INVOKER_EMAIL?: string;
}

/**
 * The secret keys that MUST be present at startup.
 * Missing any of these will cause the bootstrap to fail fast.
 */
export const REQUIRED_SECRET_KEYS = [
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
] as const;

/**
 * Optional runtime configuration that may also be sourced from the secrets
 * provider and attached to process.env during bootstrap.
 */
export const OPTIONAL_PRELOAD_KEYS = [
  'SUPABASE_JWT_SECRET',
  'SUPABASE_JWT_MODE',
  'EMAIL_CONSUMER_ENABLED',
  'AUTOMATION_QUEUE_ENABLED',
  'PORT',
  'NODE_ENV',
  'CORS_ORIGIN',
  'REDIS_URL',
  'REDIS_HOST',
  'REDIS_PORT',
  'REDIS_PASSWORD',
  'REDIS_TLS',
  'REDIS_CA_CERT_BASE64',
  'BULL_BOARD_USER',
  'BULL_BOARD_PASSWORD',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'EMAIL_FROM_NAME',
  'AUTOMATION_INVOKER_EMAIL',
  'STOREFRONT_IMAGE_ORIGINS',
  'STORAGE_PROVIDER',
  'STORAGE_BUCKET',
  'STORAGE_REGION',
  'STORAGE_ENDPOINT',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STORAGE_FORCE_PATH_STYLE',
  'STORAGE_PUBLIC_BASE_URL',
] as const;
