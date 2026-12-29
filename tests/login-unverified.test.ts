import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { createAuthDb } from './helpers/fake-auth-db';

const state = vi.hoisted(() => ({
  prisma: null as unknown,
  config: null as null | { providers: { authorize: (c: Record<string, string>) => Promise<unknown> }[] },
}));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
// next-auth est remplacé par un capteur de configuration : on teste `authorize` seul.
vi.mock('next-auth', () => {
  class CredentialsSignin extends Error {
    code = 'credentials';
  }
  return {
    CredentialsSignin,
    default: (config: never) => {
      state.config = config;
      return { handlers: {}, auth: () => null, signIn: () => null, signOut: () => null };
    },
  };
});
vi.mock('next-auth/providers/credentials', () => ({ default: (options: unknown) => options }));

import '@/lib/auth';

let ctx: ReturnType<typeof createAuthDb>;
let n = 0;
type AuthError = Error & { code?: string };
const authorize = (email: string, password: string) =>
  state.config!.providers[0].authorize({ email, password });
const failure = (email: string, password: string) =>
  authorize(email, password).then(
    () => { throw new Error('connexion acceptée à tort'); },
    (e) => e as AuthError,
  );

beforeEach(async () => {
  ctx = createAuthDb();
  state.prisma = ctx.db;
  (globalThis as unknown as { rateLimitBuckets?: Map<string, unknown> }).rateLimitBuckets?.clear();
  n++;
  await ctx.db.user.create({
    data: { email: `nonverifie${n}@example.test`, password: bcrypt.hashSync('Bon-pass1', 4), emailVerified: null },
  });
  await ctx.db.user.create({
    data: { email: `verifie${n}@example.test`, password: bcrypt.hashSync('Bon-pass1', 4), emailVerified: new Date() },
  });
});

describe('connexion et vérification d\'email', () => {
  it('refuse un compte non vérifié avec le code email_not_verified (mot de passe correct)', async () => {
    const error = await failure(`nonverifie${n}@example.test`, 'Bon-pass1');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('email_not_verified');
  });

  it('un mauvais mot de passe sur un compte non vérifié donne la réponse générique (pas de fuite)', async () => {
    const unverifiedWrong = await failure(`nonverifie${n}@example.test`, 'Mauvais-pass1');
    const unknown = await failure(`inconnu${n}@example.test`, 'Mauvais-pass1');
    const verifiedWrong = await failure(`verifie${n}@example.test`, 'Mauvais-pass1');
    expect(unverifiedWrong.message).toBe('Email ou mot de passe incorrect');
    expect(unverifiedWrong.message).toBe(unknown.message);
    expect(unverifiedWrong.message).toBe(verifiedWrong.message);
    expect(unverifiedWrong.code).not.toBe('email_not_verified');
  });

  it('accepte un compte vérifié avec le bon mot de passe', async () => {
    const user = (await authorize(`verifie${n}@example.test`, 'Bon-pass1')) as { email: string };
    expect(user.email).toBe(`verifie${n}@example.test`);
  });
});
