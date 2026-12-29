import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthDb } from './helpers/fake-auth-db';

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));

import { consumeToken, hashToken, issueToken, TOKEN_TTL_MS } from '@/lib/auth-tokens';

let ctx: ReturnType<typeof createAuthDb>;
beforeEach(() => {
  ctx = createAuthDb();
  state.prisma = ctx.db;
});

describe('jetons d\'authentification', () => {
  it('génère 32 octets aléatoires et ne stocke que le hash SHA-256', async () => {
    const raw = await issueToken('u1', 'VERIFY_EMAIL');
    expect(Buffer.from(raw, 'base64url')).toHaveLength(32);
    const [row] = ctx.state.tokens;
    expect(row.tokenHash).toBe(hashToken(raw));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(ctx.state.tokens)).not.toContain(raw);
  });

  it('deux jetons successifs sont différents', async () => {
    const a = await issueToken('u1', 'VERIFY_EMAIL');
    const b = await issueToken('u1', 'VERIFY_EMAIL');
    expect(a).not.toBe(b);
  });

  it('expire après 24 h (vérification) et 1 h (réinitialisation)', async () => {
    expect(TOKEN_TTL_MS.VERIFY_EMAIL).toBe(24 * 3600 * 1000);
    expect(TOKEN_TTL_MS.RESET_PASSWORD).toBe(3600 * 1000);
    const before = Date.now();
    await issueToken('u1', 'RESET_PASSWORD');
    const delta = ctx.state.tokens[0].expiresAt.getTime() - before;
    expect(delta).toBeGreaterThanOrEqual(3600 * 1000);
    expect(delta).toBeLessThan(3600 * 1000 + 5000);
  });

  it('accepte un jeton valable puis le refuse (usage unique)', async () => {
    const raw = await issueToken('u1', 'VERIFY_EMAIL');
    expect(await consumeToken(raw, 'VERIFY_EMAIL')).toEqual({ status: 'ok', userId: 'u1' });
    expect(await consumeToken(raw, 'VERIFY_EMAIL')).toEqual({ status: 'used' });
  });

  it('refuse un jeton expiré', async () => {
    const raw = await issueToken('u1', 'VERIFY_EMAIL');
    ctx.state.tokens[0].expiresAt = new Date(Date.now() - 1000);
    expect(await consumeToken(raw, 'VERIFY_EMAIL')).toEqual({ status: 'expired' });
    expect(ctx.state.tokens[0].usedAt).toBeNull();
  });

  it('refuse un mauvais jeton, un jeton mal formé et un non-texte', async () => {
    await issueToken('u1', 'VERIFY_EMAIL');
    expect(await consumeToken('x'.repeat(43), 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
    expect(await consumeToken('court', 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
    expect(await consumeToken('x'.repeat(500), 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
    expect(await consumeToken(undefined, 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
    expect(await consumeToken({ $ne: 1 }, 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
  });

  it('un jeton d\'un type ne sert pas pour l\'autre type', async () => {
    const reset = await issueToken('u1', 'RESET_PASSWORD');
    expect(await consumeToken(reset, 'VERIFY_EMAIL')).toEqual({ status: 'invalid' });
    expect(ctx.state.tokens[0].usedAt).toBeNull();
  });

  it('un nouveau jeton invalide l\'ancien du même type (seul le dernier lien marche)', async () => {
    const first = await issueToken('u1', 'VERIFY_EMAIL');
    const second = await issueToken('u1', 'VERIFY_EMAIL');
    expect(await consumeToken(first, 'VERIFY_EMAIL')).toEqual({ status: 'used' });
    expect(await consumeToken(second, 'VERIFY_EMAIL')).toEqual({ status: 'ok', userId: 'u1' });
  });

  it('deux consommations simultanées : une seule réussit', async () => {
    const raw = await issueToken('u1', 'RESET_PASSWORD');
    const results = await Promise.all([
      consumeToken(raw, 'RESET_PASSWORD'),
      consumeToken(raw, 'RESET_PASSWORD'),
    ]);
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(1);
  });
});
