import { describe, it, expect } from 'vitest';
import { resolveConfig } from './config.js';

describe('resolveConfig', () => {
  it('uses separate default queues for automation and email', () => {
    const previous = { ...process.env };
    try {
      delete process.env['QUEUE_NAME'];
      delete process.env['EMAIL_QUEUE_NAME'];
      process.env['REDIS_URL'] = 'redis://localhost';
      const config = resolveConfig();
      expect(config.queueName).toBe('ecomsaas-automation');
      expect(config.emailQueueName).toBe('ecomsaas');
    } finally {
      process.env = previous;
    }
  });
  function withEnv(env: Record<string, string>, fn: () => void): void {
    const prev = { ...process.env };
    Object.assign(process.env, env);
    try {
      fn();
    } finally {
      process.env = prev;
    }
  }

  it('should parse REDIS_URL', () => {
    withEnv({ REDIS_URL: 'redis://:secret@myhost:6380/2' }, () => {
      const config = resolveConfig();
      expect(config.redis.host).toBe('myhost');
      expect(config.redis.port).toBe(6380);
      expect(config.redis.password).toBe('secret');
      expect(config.redis.db).toBe(2);
    });
  });

  it('should parse REDIS_HOST and REDIS_PORT', () => {
    withEnv({ REDIS_URL: '', REDIS_HOST: '10.0.0.1', REDIS_PORT: '6381' }, () => {
      const config = resolveConfig();
      expect(config.redis.host).toBe('10.0.0.1');
      expect(config.redis.port).toBe(6381);
    });
  });

  it('should parse REDIS_PASSWORD with REDIS_HOST and REDIS_PORT', () => {
    withEnv(
      {
        REDIS_URL: '',
        REDIS_HOST: '10.0.0.1',
        REDIS_PORT: '6381',
        REDIS_PASSWORD: 'scale-secret',
      },
      () => {
        const config = resolveConfig();
        expect(config.redis.password).toBe('scale-secret');
      }
    );
  });

  it('should parse REDIS_TLS with REDIS_HOST and REDIS_PORT', () => {
    withEnv(
      {
        REDIS_URL: '',
        REDIS_HOST: '10.0.0.1',
        REDIS_PORT: '6381',
        REDIS_TLS: 'true',
      },
      () => {
        const config = resolveConfig();
        expect(config.redis.tls).toBe(true);
      }
    );
  });

  it('should parse REDIS_CA_CERT_BASE64', () => {
    withEnv(
      {
        REDIS_URL: '',
        REDIS_HOST: '10.0.0.1',
        REDIS_TLS: 'true',
        REDIS_CA_CERT_BASE64: Buffer.from(
          '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----'
        ).toString('base64'),
      },
      () => {
        const config = resolveConfig();
        expect(config.redis.ca).toBe('-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----');
      }
    );
  });

  it('should default port to 6379', () => {
    withEnv({ REDIS_URL: 'redis://localhost' }, () => {
      const config = resolveConfig();
      expect(config.redis.port).toBe(6379);
    });
  });

  it('should throw if no Redis configured', () => {
    withEnv({ REDIS_URL: '', REDIS_HOST: '' }, () => {
      expect(() => resolveConfig()).toThrow('Worker requires Redis');
    });
  });

  it('should throw on invalid REDIS_URL', () => {
    withEnv({ REDIS_URL: 'not-a-url' }, () => {
      expect(() => resolveConfig()).toThrow('cannot parse as URL');
    });
  });

  it('should throw on invalid REDIS_PORT', () => {
    withEnv({ REDIS_URL: '', REDIS_HOST: 'localhost', REDIS_PORT: 'abc' }, () => {
      expect(() => resolveConfig()).toThrow('Invalid Redis port');
    });
  });

  it('should default queueName and logLevel', () => {
    withEnv({ REDIS_URL: 'redis://localhost' }, () => {
      const config = resolveConfig();
      expect(config.queueName).toBe('ecomsaas-automation');
      expect(config.logLevel).toBe('info');
      expect(config.runtimeMode).toBe('consumer');
      expect(config.consumer.enabled).toBe(true);
      expect(config.scheduler.enabled).toBe(false);
    });
  });

  it('should enable in-process scheduler when SCHEDULER_ENABLED=true', () => {
    withEnv({ REDIS_URL: 'redis://localhost', SCHEDULER_ENABLED: 'true' }, () => {
      const config = resolveConfig();
      expect(config.runtimeMode).toBe('all');
      expect(config.consumer.enabled).toBe(true);
      expect(config.scheduler.enabled).toBe(true);
    });
  });

  it('should treat invalid SCHEDULER_ENABLED as the default (false)', () => {
    withEnv({ REDIS_URL: 'redis://localhost', SCHEDULER_ENABLED: 'maybe' }, () => {
      const config = resolveConfig();
      expect(config.runtimeMode).toBe('consumer');
      expect(config.scheduler.enabled).toBe(false);
    });
  });

  it('should run in scheduler-only mode when WORKER_MODE=scheduler', () => {
    withEnv({ REDIS_URL: 'redis://localhost', WORKER_MODE: 'scheduler' }, () => {
      const config = resolveConfig();
      expect(config.runtimeMode).toBe('scheduler');
      expect(config.consumer.enabled).toBe(false);
      expect(config.scheduler.enabled).toBe(true);
    });
  });

  it('should allow combined scheduler and consumer mode explicitly', () => {
    withEnv({ REDIS_URL: 'redis://localhost', WORKER_MODE: 'all' }, () => {
      const config = resolveConfig();
      expect(config.runtimeMode).toBe('all');
      expect(config.consumer.enabled).toBe(true);
      expect(config.scheduler.enabled).toBe(true);
    });
  });

  it('should use custom QUEUE_NAME', () => {
    withEnv({ REDIS_URL: 'redis://localhost', QUEUE_NAME: 'custom-q' }, () => {
      const config = resolveConfig();
      expect(config.queueName).toBe('custom-q');
    });
  });

  it('should resolve optional Supabase and email settings', () => {
    withEnv(
      {
        REDIS_URL: 'redis://localhost',
        SUPABASE_URL: 'https://demo.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role',
        STRIPE_SECRET_KEY: 'sk_test_123',
        RESEND_API_KEY: 're_test_key',
        EMAIL_FROM: 'ops@example.com',
        EMAIL_FROM_NAME: 'Ops',
      },
      () => {
        const config = resolveConfig();
        expect(config.supabase).toEqual({
          url: 'https://demo.supabase.co',
          serviceRoleKey: 'service-role',
        });
        expect(config.stripe).toEqual({
          secretKey: 'sk_test_123',
        });
        expect(config.email).toEqual({
          apiKey: 're_test_key',
          fromEmail: 'ops@example.com',
          fromName: 'Ops',
        });
      }
    );
  });
});
