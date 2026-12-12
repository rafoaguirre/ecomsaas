import type { ConfigService } from '@nestjs/config';
import type { HttpAdapterHost } from '@nestjs/core';
import type { Queue } from '@ecomsaas/infrastructure/queue';
import { describe, expect, it, vi } from 'vitest';
import { BullBoardModule } from './bull-board.module';

vi.mock('@bull-board/api', () => ({ createBullBoard: vi.fn() }));
vi.mock('@bull-board/api/bullMQAdapter', () => ({ BullMQAdapter: class {} }));
vi.mock('@bull-board/express', () => ({
  ExpressAdapter: class {
    setBasePath = vi.fn();
    getRouter = () => 'dashboard-router';
  },
}));

function mount(settings: Record<string, string>) {
  const use = vi.fn();
  new BullBoardModule(
    { httpAdapter: { use } } as unknown as HttpAdapterHost,
    { getBullQueue: () => ({}) } as unknown as Queue,
    { get: (name: string) => settings[name] } as unknown as ConfigService
  ).onModuleInit();
  return use;
}

describe('queue dashboard', () => {
  it.each(['development', 'stage', 'dev', 'production'])('requires a password in %s', (env) => {
    expect(mount({ NODE_ENV: env })).not.toHaveBeenCalled();
    expect(mount({ NODE_ENV: env, BULL_BOARD_PASSWORD: '  ' })).not.toHaveBeenCalled();
  });

  it('rejects absent or incorrect credentials before dispatching to the dashboard', () => {
    const use = mount({ BULL_BOARD_PASSWORD: 'fixture-only' });
    expect(use).toHaveBeenNthCalledWith(1, '/admin/queues', expect.any(Function));
    expect(use).toHaveBeenNthCalledWith(2, '/admin/queues', 'dashboard-router');
    const authorize = use.mock.calls[0]?.[1];
    const next = vi.fn();
    const response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), end: vi.fn() };
    const basic = (password: string) =>
      'Basic ' + Buffer.from('admin:' + password).toString('base64');
    for (const authorization of [undefined, basic('invalid-pass')]) {
      authorize({ headers: { authorization } }, response, next);
      expect(response.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    }
    authorize({ headers: { authorization: basic('fixture-only') } }, response, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
