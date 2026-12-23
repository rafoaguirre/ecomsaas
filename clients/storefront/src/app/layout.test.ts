import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publicVisitor } from '@/lib/portfolio/audience';
import { createClient } from '@/lib/supabase/server';
import RootLayout from './layout';
import NotFound from './not-found';

vi.mock('./globals.css', () => ({}));
vi.mock('@/lib/portfolio/audience', () => ({ publicVisitor: vi.fn() }));
vi.mock('@/lib/portfolio/gateway', () => ({ portfolioSettings: () => ({ siteKey: 'demo' }) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  })),
}));
vi.mock('./(auth)/actions', () => ({ logout: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/stores/missing' }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('sonner', () => ({ Toaster: () => null }));

beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubEnv('WEB_RUNTIME', 'test');
  vi.stubEnv('WEB_SITE_URL', 'https://shop.example.test');
  vi.stubEnv('WEB_VENDOR_URL', 'https://vendor.example.test');
  vi.stubEnv('WEB_SUPABASE_URL', 'https://auth.example.test');
  vi.stubEnv('WEB_SUPABASE_ANON_KEY', 'sb_publishable_fixture');
  vi.stubEnv('WEB_STRIPE_PUBLISHABLE_KEY', 'pk_test_fixture');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function remount(demo: boolean) {
  vi.mocked(publicVisitor).mockResolvedValue(demo);
  const tree = await RootLayout({ children: React.createElement(NotFound) });
  // A hard navigation to a 404 can render client components before the
  // layout's settings script has been mounted in the new document.
  const getElementById = vi.fn(() => null);
  vi.stubGlobal('document', { getElementById });
  const html = renderToStaticMarkup(tree);
  expect(getElementById).not.toHaveBeenCalledWith('ecomsaas-public-settings');
  return html;
}

it('renders the private navigation before the settings script mounts', async () => {
  const html = await remount(false);
  expect(html).toContain('href="https://vendor.example.test"');
  expect(html).toContain('Page not found');
  expect(html).toMatch(/href="\/"[^>]*>Back to the marketplace/);
});

it('keeps account links and private settings out of a guest error page', async () => {
  const html = await remount(true);
  expect(html).toContain('Portfolio demo');
  expect(html).not.toMatch(
    /vendor\.example|auth\.example|pk_test_|sb_publishable_|Sign In|Register/
  );
  expect(createClient).not.toHaveBeenCalled();
});
