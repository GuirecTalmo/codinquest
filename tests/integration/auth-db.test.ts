// Tests sur un VRAI Postgres jetable. Ignorés sans TEST_DATABASE_URL (la CI
// unitaire n'a pas de base) :
//   TEST_DATABASE_URL=postgresql://... npx prisma migrate deploy && npm test
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

const url = process.env.TEST_DATABASE_URL;
const session = vi.hoisted(() => ({ userId: '' }));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: session.userId } }) }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: () => ({ success: true, retryAfterSeconds: 0 }) }));

describe.skipIf(!url)('auth sur Postgres réel', () => {
  let prisma: typeof import('@/lib/prisma').prisma;
  let tokens: typeof import('@/lib/auth-tokens');

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = (await import('@/lib/prisma')).prisma;
    tokens = await import('@/lib/auth-tokens');
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const mkUser = (email: string) =>
    prisma.user.create({ data: { email, password: bcrypt.hashSync('Motdepasse1', 4) } });

  it('un nouvel utilisateur n\'est pas vérifié par défaut', async () => {
    const u = await mkUser(`db-defaut-${Date.now()}@example.test`);
    expect(u.emailVerified).toBeNull();
    await prisma.user.delete({ where: { id: u.id } });
  });

  it('suppression de compte : la route DELETE supprime aussi les jetons (cascade)', async () => {
    const { DELETE } = await import('@/app/api/user/account/route');
    const u = await mkUser(`db-cascade-${Date.now()}@example.test`);
    const other = await mkUser(`db-autre-${Date.now()}@example.test`);
    await tokens.issueToken(u.id, 'VERIFY_EMAIL');
    await tokens.issueToken(u.id, 'RESET_PASSWORD');
    const otherToken = await tokens.issueToken(other.id, 'RESET_PASSWORD');
    session.userId = u.id;

    const res = await DELETE(
      new Request('http://test/api/user/account', { method: 'DELETE', body: JSON.stringify({ password: 'Motdepasse1' }) }),
    );
    expect(res.status).toBe(200);
    expect(await prisma.authToken.count({ where: { userId: u.id } })).toBe(0);
    expect(await prisma.user.findUnique({ where: { id: u.id } })).toBeNull();
    // Les jetons de l'autre utilisateur sont intacts.
    expect(await tokens.consumeToken(otherToken, 'RESET_PASSWORD')).toEqual({ status: 'ok', userId: other.id });
    await prisma.user.delete({ where: { id: other.id } });
  });

  it('consommation concurrente d\'un même jeton : une seule réussit (UPDATE conditionnel)', async () => {
    const u = await mkUser(`db-course-${Date.now()}@example.test`);
    const raw = await tokens.issueToken(u.id, 'RESET_PASSWORD');
    const results = await Promise.all(Array.from({ length: 8 }, () => tokens.consumeToken(raw, 'RESET_PASSWORD')));
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(1);
    await prisma.user.delete({ where: { id: u.id } });
  });

  it('le hash du jeton est unique en base', async () => {
    const u = await mkUser(`db-unique-${Date.now()}@example.test`);
    const data = { userId: u.id, type: 'VERIFY_EMAIL' as const, tokenHash: `h-${Date.now()}`, expiresAt: new Date() };
    await prisma.authToken.create({ data });
    await expect(prisma.authToken.create({ data })).rejects.toThrow();
    await prisma.user.delete({ where: { id: u.id } });
  });
});
