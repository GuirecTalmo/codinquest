import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: (...a: unknown[]) => state.query(...a) },
}));

import { GET } from '@/app/api/health/route';

afterEach(() => {
  vi.useRealTimers();
  state.query.mockReset();
});

describe('GET /api/health', () => {
  it('200 {status:ok} et no-store quand la base répond', async () => {
    state.query.mockResolvedValue([{ '?column?': 1 }]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('503 sans détail d\'erreur quand la base est en panne', async () => {
    state.query.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432 secret-host'));
    const res = await GET();
    expect(res.status).toBe(503);
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/ECONNREFUSED|secret|5432/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('503 quand la base ne répond pas dans le délai', async () => {
    vi.useFakeTimers();
    state.query.mockReturnValue(new Promise(() => {}));
    const p = GET();
    await vi.advanceTimersByTimeAsync(3500);
    expect((await p).status).toBe(503);
  });
});
