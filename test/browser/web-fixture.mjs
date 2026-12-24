import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  return { origin, page };
}
