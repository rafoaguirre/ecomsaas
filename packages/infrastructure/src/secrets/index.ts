export class StripeTestKeyRequiredError extends Error {
  static readonly description = 'This stack requires a Stripe test key';

  constructor() {
    super(StripeTestKeyRequiredError.description);
  }
}

// Opt in only on dedicated test stacks, including manual first deployments.
export function enforceStripeTestMode(env: NodeJS.ProcessEnv): void {
  if (
    env['REQUIRE_STRIPE_TEST_KEY'] === 'true' &&
    !/^[sr]k_test_[A-Za-z0-9_]+$/.test(env['STRIPE_SECRET_KEY'] ?? '')
  ) {
    throw new StripeTestKeyRequiredError();
  }
}

export type {
  SecretsManager,
  SecretsManagerOptions,
  InfisicalSecretsConfig,
  InfisicalClient,
  BootstrapEnvWithSecretsOptions,
  PreloadSecretsOptions,
  ApplySecretsToEnvOptions,
  LoadLocalEnvFilesOptions,
} from './SecretsManager';
export {
  EnvSecretsManager,
  InfisicalSecretsManager,
  InfisicalSdkClient,
  InMemorySecretsManager,
  SecretNotFoundError,
  preloadSecrets,
  bootstrapEnvWithSecrets,
  applySecretsToEnv,
  loadLocalEnvFiles,
  createSecretsManager,
  resolveSecretsManagerOptionsFromEnv,
  defaultSecretsManager,
} from './SecretsManager';
