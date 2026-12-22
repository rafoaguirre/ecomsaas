import { existsSync, readFileSync } from 'node:fs';

// The test listener publishes this file atomically on a private, read-only mount.
// Re-read on each delivery so reconnects never leave a stale signing key in Nest.
export function readTestSigningSecret(file: string): string {
  let secret: string;
  try {
    secret = readFileSync(file, 'utf8').trimEnd();
  } catch {
    throw new Error('Test listener signing file unavailable');
  }
  if (!/^whsec_[A-Za-z0-9_]+$/.test(secret)) throw new Error('Invalid test signing secret');
  return secret;
}

export async function checkSigningFile(env: NodeJS.ProcessEnv) {
  const file = env.STRIPE_WEBHOOK_SECRET_FILE;
  if (!file) return false;
  if (
    env.REQUIRE_STRIPE_TEST_KEY !== 'true' ||
    env.SECRETS_PROVIDER !== 'env' ||
    env.STRIPE_WEBHOOK_SECRET
  )
    throw new Error('Use a single signing source on the test stack');
  // Wait only for the atomic file handoff. The listener may need a running
  // API to recover from a failed delivery, so its health cannot gate startup.
  for (let attempt = 0; attempt < 120 && !existsSync(file); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  readTestSigningSecret(file);
  return true;
}
