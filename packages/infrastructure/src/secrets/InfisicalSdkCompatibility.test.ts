import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { describe, expect, it } from 'vitest';
import { InfisicalSdkClient, InfisicalSecretsManager } from './SecretsManager';

describe('Infisical SDK security-update compatibility', () => {
  it('loads the real SDK, authenticates once and reads secrets through the application adapter', async () => {
    const requests: {
      method: string | undefined;
      url: URL;
      headers: IncomingHttpHeaders;
      body: string;
    }[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      requests.push({ method: request.method, url, headers: request.headers, body });
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/v1/auth/universal-auth/login') {
        response.end(JSON.stringify({ accessToken: 'fixture-access-token' }));
        return;
      }
      if (url.pathname === '/api/v3/secrets/raw/TEST_KEY') {
        response.end(JSON.stringify({ secret: { secretValue: 'fixture-value' } }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ message: 'Secret not found' }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a local TCP server');
      // Use the real lazy SDK import so its Zod-backed schema initialization
      // and HTTP client execute with the security overrides installed in CI.
      const manager = new InfisicalSecretsManager(
        new InfisicalSdkClient({
          clientId: 'fixture-client',
          clientSecret: 'fixture-client-secret',
          projectId: 'fixture-project',
          environment: 'test',
          secretPath: '/backend',
          siteUrl: `http://127.0.0.1:${address.port}`,
        })
      );
      await expect(manager.getRequired('TEST_KEY')).resolves.toBe('fixture-value');
      await expect(manager.get('TEST_KEY')).resolves.toBe('fixture-value');
      await expect(manager.get('MISSING_KEY')).resolves.toBeUndefined();

      const logins = requests.filter(({ url }) => url.pathname.endsWith('/login'));
      expect(logins).toHaveLength(1);
      expect(logins[0]?.method).toBe('POST');
      expect(JSON.parse(logins[0]?.body ?? '')).toEqual({
        clientId: 'fixture-client',
        clientSecret: 'fixture-client-secret',
      });
      const reads = requests.filter(({ method }) => method === 'GET');
      expect(reads).toHaveLength(2);
      for (const read of reads) {
        expect(read.headers.authorization).toBe('Bearer fixture-access-token');
        expect(read.url.searchParams.get('workspaceId')).toBe('fixture-project');
        expect(read.url.searchParams.get('environment')).toBe('test');
        expect(read.url.searchParams.get('secretPath')).toBe('/backend');
        expect(read.url.searchParams.get('includeImports')).toBe('true');
        expect(read.url.searchParams.get('viewSecretValue')).toBe('true');
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  });
});
