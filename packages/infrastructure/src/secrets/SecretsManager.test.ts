import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applySecretsToEnv,
  bootstrapEnvWithSecrets,
  createSecretsManager,
  EnvSecretsManager,
  InfisicalSecretsManager,
  InMemorySecretsManager,
  loadLocalEnvFiles,
  preloadSecrets,
  resolveSecretsManagerOptionsFromEnv,
  SecretNotFoundError,
} from './SecretsManager';
import type { SecretsManager } from './SecretsManager';

describe('EnvSecretsManager', () => {
  let manager: SecretsManager;
  const mockEnv: Record<string, string | undefined> = {
    API_KEY: 'test-api-key',
    DATABASE_URL: 'postgres://localhost',
  };

  beforeEach(() => {
    manager = new EnvSecretsManager(mockEnv);
  });

  it('should get existing secret', async () => {
    const value = await manager.get('API_KEY');
    expect(value).toBe('test-api-key');
  });

  it('should return undefined for non-existent secret', async () => {
    const value = await manager.get('NON_EXISTENT');
    expect(value).toBeUndefined();
  });

  it('should get required secret', async () => {
    const value = await manager.getRequired('DATABASE_URL');
    expect(value).toBe('postgres://localhost');
  });

  it('should throw SecretNotFoundError for missing required secret', async () => {
    await expect(manager.getRequired('MISSING_KEY')).rejects.toThrow(SecretNotFoundError);
  });

  it('should check if secret exists', async () => {
    expect(await manager.has('API_KEY')).toBe(true);
    expect(await manager.has('MISSING')).toBe(false);
  });

  it('should set secret', async () => {
    await manager.set('NEW_KEY', 'new-value');
    const value = await manager.get('NEW_KEY');
    expect(value).toBe('new-value');
  });

  it('should cache secrets after first access', async () => {
    // First access
    await manager.get('API_KEY');

    // Modify env directly (shouldn't affect cached value)
    mockEnv.API_KEY = 'modified-key';

    // Should return cached value
    const value = await manager.get('API_KEY');
    expect(value).toBe('test-api-key');
  });
});

describe('InMemorySecretsManager', () => {
  let manager: InMemorySecretsManager;

  beforeEach(() => {
    manager = new InMemorySecretsManager();
  });

  it('should get and set secrets', async () => {
    await manager.set('TEST_KEY', 'test-value');
    const value = await manager.get('TEST_KEY');
    expect(value).toBe('test-value');
  });

  it('should return undefined for non-existent secret', async () => {
    const value = await manager.get('NON_EXISTENT');
    expect(value).toBeUndefined();
  });

  it('should throw for missing required secret', async () => {
    await expect(manager.getRequired('MISSING')).rejects.toThrow(SecretNotFoundError);
  });

  it('should check if secret exists', async () => {
    await manager.set('KEY', 'value');
    expect(await manager.has('KEY')).toBe(true);
    expect(await manager.has('MISSING')).toBe(false);
  });

  it('should clear all secrets', async () => {
    await manager.set('KEY1', 'value1');
    await manager.set('KEY2', 'value2');

    manager.clear();

    expect(await manager.has('KEY1')).toBe(false);
    expect(await manager.has('KEY2')).toBe(false);
  });
});

describe('createSecretsManager', () => {
  it('should create env-based manager by default', async () => {
    const manager = createSecretsManager({
      env: { TEST: 'value' },
    });

    const value = await manager.get('TEST');
    expect(value).toBe('value');
  });

  it('should create memory-based manager when specified', async () => {
    const manager = createSecretsManager({ type: 'memory' });
    await manager.set('KEY', 'value');
    const value = await manager.get('KEY');
    expect(value).toBe('value');
  });

  it('should throw when infisical manager is missing config and client', () => {
    expect(() => createSecretsManager({ type: 'infisical' })).toThrow(
      "Missing 'infisical' config for type='infisical'"
    );
  });

  it('should create infisical manager using custom client override', async () => {
    const manager = createSecretsManager({
      type: 'infisical',
      infisicalClient: {
        async getSecret(key: string) {
          return key === 'API_KEY' ? 'from-client' : undefined;
        },
      },
    });

    expect(await manager.get('API_KEY')).toBe('from-client');
  });
});

describe('InfisicalSecretsManager', () => {
  it('recognizes the pinned SDK v5 missing-secret error format', async () => {
    const failure = new Error(
      '[URL=/api/v3/secrets/raw/OPTIONAL] [Method=GET] [StatusCode=404] Secret not found'
    );
    failure.name = 'InfisicalSDKRequestError';
    const manager = new InfisicalSecretsManager({ getSecret: vi.fn().mockRejectedValue(failure) });
    expect(await manager.get('OPTIONAL')).toBeUndefined();
  });

  it('maps a missing remote secret to absence but still rejects required keys', async () => {
    const manager = new InfisicalSecretsManager({
      getSecret: vi.fn().mockRejectedValue({ statusCode: 404 }),
    });

    expect(await manager.get('OPTIONAL')).toBeUndefined();
    await expect(manager.getRequired('REQUIRED')).rejects.toThrow(SecretNotFoundError);
  });

  it.each([401, 403, 500])('propagates provider errors with HTTP status %s', async (statusCode) => {
    const failure = { statusCode };
    const manager = new InfisicalSecretsManager({
      getSecret: vi.fn().mockRejectedValue(failure),
    });
    await expect(manager.get('KEY')).rejects.toBe(failure);
  });

  it('should fetch from client and cache values', async () => {
    let calls = 0;
    const manager = new InfisicalSecretsManager({
      async getSecret(key: string) {
        calls++;
        return key === 'API_KEY' ? 'from-infisical' : undefined;
      },
    });

    expect(await manager.get('API_KEY')).toBe('from-infisical');
    expect(await manager.get('API_KEY')).toBe('from-infisical');
    expect(calls).toBe(1);
  });
});

describe('preloadSecrets', () => {
  it('should preload required keys and optionally attach to env', async () => {
    const manager = new InMemorySecretsManager();
    await manager.set('A', '1');
    await manager.set('B', '2');

    const targetEnv: Record<string, string | undefined> = { B: 'existing' };

    const resolved = await preloadSecrets(manager, ['A', 'B'], {
      attachToEnv: true,
      env: targetEnv,
      overwriteExisting: false,
    });

    expect(resolved).toEqual({ A: '1', B: '2' });
    expect(targetEnv.A).toBe('1');
    expect(targetEnv.B).toBe('existing');
  });
});

describe('resolveSecretsManagerOptionsFromEnv', () => {
  it('should default to env provider', () => {
    const options = resolveSecretsManagerOptionsFromEnv({});

    expect(options).toEqual({
      type: 'env',
      env: {},
    });
  });

  it('should resolve infisical provider options from env', () => {
    const env = {
      SECRETS_PROVIDER: 'infisical',
      INFISICAL_CLIENT_ID: 'client-id',
      INFISICAL_CLIENT_SECRET: 'client-secret',
      INFISICAL_PROJECT_ID: 'project-id',
      INFISICAL_ENVIRONMENT: 'prod',
      INFISICAL_SECRET_PATH: '/backend',
      INFISICAL_SITE_URL: 'https://app.infisical.test',
    };

    expect(resolveSecretsManagerOptionsFromEnv(env)).toEqual({
      type: 'infisical',
      env,
      infisical: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        projectId: 'project-id',
        environment: 'prod',
        secretPath: '/backend',
        siteUrl: 'https://app.infisical.test',
      },
    });
  });

  it('should throw when infisical bootstrap vars are missing', () => {
    expect(() =>
      resolveSecretsManagerOptionsFromEnv({
        SECRETS_PROVIDER: 'infisical',
        INFISICAL_CLIENT_ID: 'client-id',
      })
    ).toThrow('SECRETS_PROVIDER=infisical requires INFISICAL_CLIENT_ID');
  });
});

describe('bootstrapEnvWithSecrets', () => {
  it('boots with absent optional Infisical keys without masking required-key failures', async () => {
    const manager = new InfisicalSecretsManager({
      getSecret: vi.fn().mockImplementation(async (key: string) => {
        if (key === 'REQUIRED') return 'configured';
        throw { statusCode: 404 };
      }),
    });
    const env: Record<string, string | undefined> = {};
    await expect(
      bootstrapEnvWithSecrets({
        manager,
        env,
        requiredKeys: ['REQUIRED'],
        optionalKeys: ['OPTIONAL'],
      })
    ).resolves.toEqual({ REQUIRED: 'configured' });
    expect(env).toEqual({ REQUIRED: 'configured' });
    await expect(
      bootstrapEnvWithSecrets({ manager, env, requiredKeys: ['MISSING'] })
    ).rejects.toThrow(SecretNotFoundError);
  });

  it('does not fetch optional values already supplied by the environment', async () => {
    const client = { getSecret: vi.fn().mockRejectedValue(new Error('provider unavailable')) };
    const manager = new InfisicalSecretsManager(client);
    await expect(
      bootstrapEnvWithSecrets({ manager, env: { PORT: '3000' }, optionalKeys: ['PORT'] })
    ).resolves.toEqual({ PORT: '3000' });
    expect(client.getSecret).not.toHaveBeenCalled();
  });

  it('fetches an existing optional value when overwrite is explicitly requested', async () => {
    const client = { getSecret: vi.fn().mockResolvedValue('4000') };
    const manager = new InfisicalSecretsManager(client);
    const env = { PORT: '3000' };
    await bootstrapEnvWithSecrets({
      manager,
      env,
      optionalKeys: ['PORT'],
      overwriteExisting: true,
    });
    expect(env.PORT).toBe('4000');
    expect(client.getSecret).toHaveBeenCalledWith('PORT');
  });

  it('should resolve required and optional keys and attach them to env', async () => {
    const manager = new InMemorySecretsManager();
    await manager.set('A', '1');
    await manager.set('B', '2');

    const env: Record<string, string | undefined> = {
      SECRETS_PROVIDER: 'env',
      A: 'existing',
    };

    const resolved = await bootstrapEnvWithSecrets({
      manager,
      env,
      requiredKeys: ['A'],
      optionalKeys: ['B', 'C'],
      overwriteExisting: false,
    });

    expect(resolved).toEqual({ A: '1', B: '2' });
    expect(env.A).toBe('existing');
    expect(env.B).toBe('2');
  });

  it('should create the manager from env when none is provided', async () => {
    const env: Record<string, string | undefined> = {
      SECRETS_PROVIDER: 'env',
      REQUIRED_KEY: 'value',
      OPTIONAL_KEY: 'optional',
    };

    const resolved = await bootstrapEnvWithSecrets({
      env,
      requiredKeys: ['REQUIRED_KEY'],
      optionalKeys: ['OPTIONAL_KEY'],
    });

    expect(resolved).toEqual({
      REQUIRED_KEY: 'value',
      OPTIONAL_KEY: 'optional',
    });
  });
});

describe('applySecretsToEnv', () => {
  it('should overwrite existing values when enabled', () => {
    const env: Record<string, string | undefined> = { A: 'old' };

    applySecretsToEnv({ A: 'new' }, { env, overwriteExisting: true });

    expect(env.A).toBe('new');
  });
});

describe('loadLocalEnvFiles', () => {
  it('should load package env files and let .env.local override .env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'local-env-'));

    try {
      writeFileSync(join(dir, '.env'), 'REDIS_URL=redis://base\nQUEUE_NAME=base-queue\n');
      writeFileSync(join(dir, '.env.local'), 'QUEUE_NAME=local-queue\nLOG_LEVEL=debug\n');

      const env: Record<string, string | undefined> = {};
      const loaded = loadLocalEnvFiles({ cwd: dir, env });

      expect(loaded).toHaveLength(2);
      expect(env.REDIS_URL).toBe('redis://base');
      expect(env.QUEUE_NAME).toBe('local-queue');
      expect(env.LOG_LEVEL).toBe('debug');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('should preserve shell-provided variables over env file values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'local-env-'));

    try {
      writeFileSync(join(dir, '.env'), 'REDIS_URL=redis://from-file\n');

      const env: Record<string, string | undefined> = {
        REDIS_URL: 'redis://from-shell',
      };

      loadLocalEnvFiles({ cwd: dir, env });

      expect(env.REDIS_URL).toBe('redis://from-shell');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
