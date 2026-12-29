import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';

// Run the built web app and real server actions against simulated services.
// Both listeners get fresh loopback ports per test.
function startWeb(client, api, env) {
  return spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '0'],
    {
      cwd: new URL(`../../clients/${client}/`, import.meta.url),
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        WEB_SUPABASE_URL: api,
        WEB_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
        INTERNAL_API_URL: api,
        STOREFRONT_MODE: 'private',
        ...env,
      },
    }
  );
}

async function webOrigin(child) {
  for await (const line of createInterface({ input: child.stdout })) {
    const address = line.match(/http:\/\/127\.0\.0\.1:\d+/);
    if (address) return address[0];
  }
  throw new Error('Web server did not start. Run pnpm build first.');
}

export async function openWeb(t, client, server, env = {}) {
  // Stop the browser and drain Next before retiring the API used by prefetches.
  let child;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (child?.kill()) await once(child, 'exit');
      server.close();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  child = startWeb(client, 'http://127.0.0.1:' + server.address().port, env);
  const origin = await webOrigin(child);
  browser = await chromium.launch({ channel: 'chrome' });
  const context = await browser.newContext();
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  return { origin, page };
}

export async function openAccount(t, client, handle, { store, env } = {}) {
  const user = {
    id: randomUUID(),
    email: client === 'vendor' ? 'vendor@example.test' : 'buyer@example.test',
    app_metadata: { role: client === 'vendor' ? 'Vendor' : 'Customer' },
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const { pathname } = url;
    const send = (data, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (pathname === '/auth/v1/user') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] ?? '*'
      );
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
      return send(user);
    }
    if (store && pathname === '/rest/v1/vendor_profiles') return send([{ id: user.id }]);
    if (store && pathname === '/rest/v1/stores') return send([store]);
    return handle(req, url, send, user);
  });
  const { origin, page } = await openWeb(t, client, server, env);
  const session = {
    user,
    access_token: 'fixture',
    refresh_token: 'fixture',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  await page.context().addCookies([
    {
      name: 'ecom-' + client + '-session',
      value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
      url: origin,
    },
  ]);
  return { origin, page, user };
}
