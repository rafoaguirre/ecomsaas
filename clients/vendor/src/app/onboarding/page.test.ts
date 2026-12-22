import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { onboardingState } from '@/lib/auth';
import OnboardingPage from './page';

vi.mock('@/lib/auth', () => ({ onboardingState: vi.fn() }));
vi.mock('@/app/(auth)/actions', () => ({ logout: vi.fn() }));
vi.mock('./actions', () => ({ createStore: vi.fn() }));
vi.mock('@/components/store-form', () => ({
  StoreForm: () =>
    React.createElement('form', {}, React.createElement('input', { required: true })),
}));

afterEach(() => vi.unstubAllGlobals());

it('offers sign out outside the required store form before the vendor has a store', async () => {
  vi.stubGlobal('React', React);
  vi.mocked(onboardingState).mockResolvedValue('new');
  const html = renderToStaticMarkup(await OnboardingPage());
  expect(onboardingState).toHaveBeenCalledOnce();
  const forms = html.match(/<form\b[\s\S]*?<\/form>/g);
  expect(forms).toHaveLength(2);
  expect(forms?.[0]).toContain('Sign Out');
  expect(forms?.[0]).toContain('type="submit"');
  expect(forms?.[1]).toContain('required');
});

it('keeps sign out available without offering to create a replacement store', async () => {
  vi.stubGlobal('React', React);
  vi.mocked(onboardingState).mockResolvedValue('missing-store');
  const html = renderToStaticMarkup(await OnboardingPage());
  expect(html).toContain('Sign Out');
  expect(html).toContain('Contact support');
  expect(html).not.toContain('required');
});
