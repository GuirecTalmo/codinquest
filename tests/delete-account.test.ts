import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

// Faux Prisma en mémoire à deux utilisateurs : permet de vérifier que la
// suppression vise le bon compte et épargne l'autre.
interface U { id: string; email: string; password: string }
interface A { id: string; userId: string }
interface UA { id: string; attemptId: string }

const state = vi.hoisted(() => ({
  prisma: null as unknown,
  session: null as null | { user: { id: string } },
  limited: false,
}));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => state.session }));
const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/rate-limit', () => ({ rateLimit: rateLimitMock }));

import { DELETE } from '@/app/api/user/account/route';

let users: U[];
let attempts: A[];
let answers: UA[];
let failTransaction = false;

function makeDb() {
  const tx = {
    userAnswer: {
      deleteMany: async ({ where }: { where: { attempt: { userId: string } } }) => {
        const ids = new Set(attempts.filter((a) => a.userId === where.attempt.userId).map((a) => a.id));
        answers = answers.filter((x) => !ids.has(x.attemptId));
      },
    },
    quizAttempt: {
      deleteMany: async ({ where }: { where: { userId: string } }) => {
        attempts = attempts.filter((a) => a.userId !== where.userId);
      },
    },
    user: {
      delete: async ({ where }: { where: { id: string } }) => {
        if (failTransaction) throw new Error('boom');
        users = users.filter((u) => u.id !== where.id);
      },
    },
  };
  return {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        users.find((u) => u.id === where.id) ?? null,
    },
    // Transaction « tout ou rien » : on restaure l'état si le callback échoue.
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => {
      const snapshot = { users: [...users], attempts: [...attempts], answers: [...answers] };
      try {
        return await fn(tx);
      } catch (e) {
        ({ users, attempts, answers } = snapshot);
        throw e;
      }
    },
  };
}

function del(body: unknown) {
  return DELETE(
    new Request('http://test/api/user/account', {
      method: 'DELETE',
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  failTransaction = false;
  users = [
    { id: 'alice', email: 'Alice@test.fr', password: bcrypt.hashSync('Alice-pass1', 4) },
    { id: 'bob', email: 'bob@test.fr', password: bcrypt.hashSync('Bob-pass1', 4) },
  ];
  attempts = [
    { id: 'a1', userId: 'alice' },
    { id: 'a2', userId: 'alice' },
    { id: 'b1', userId: 'bob' },
  ];
  answers = [
    { id: 'x1', attemptId: 'a1' },
    { id: 'x2', attemptId: 'a2' },
    { id: 'y1', attemptId: 'b1' },
  ];
  state.prisma = makeDb();
  state.session = { user: { id: 'alice' } };
  rateLimitMock.mockReset();
  rateLimitMock.mockReturnValue({ success: true, retryAfterSeconds: 0 });
});

describe('DELETE /api/user/account', () => {
  it('refuse (401) sans session et ne supprime rien', async () => {
    state.session = null;
    const res = await del({ password: 'Alice-pass1' });
    expect(res.status).toBe(401);
    expect(users).toHaveLength(2);
    expect(attempts).toHaveLength(3);
  });

  it('refuse (403) un mauvais mot de passe et ne supprime rien', async () => {
    const res = await del({ password: 'mauvais' });
    expect(res.status).toBe(403);
    expect(users).toHaveLength(2);
    expect(attempts).toHaveLength(3);
    expect(answers).toHaveLength(3);
  });

  it('refuse (400) un corps sans mot de passe', async () => {
    const res = await del({});
    expect(res.status).toBe(400);
    expect(users).toHaveLength(2);
  });

  it('supprime l’utilisateur, ses tentatives et ses réponses', async () => {
    const res = await del({ password: 'Alice-pass1' });
    expect(res.status).toBe(200);
    expect(users.map((u) => u.id)).toEqual(['bob']);
    expect(attempts.map((a) => a.id)).toEqual(['b1']);
    expect(answers.map((x) => x.id)).toEqual(['y1']);
  });

  it('ne peut pas supprimer le compte d’un autre (userId du corps ignoré, mot de passe de l’autre refusé)', async () => {
    // Alice tente de viser Bob avec un userId dans le corps et le mot de passe de Bob.
    const res = await del({ userId: 'bob', password: 'Bob-pass1' });
    expect(res.status).toBe(403); // vérifié contre le hash d'Alice
    expect(users).toHaveLength(2);

    // Même avec son propre mot de passe, seule Alice est supprimée.
    const res2 = await del({ userId: 'bob', password: 'Alice-pass1' });
    expect(res2.status).toBe(200);
    expect(users.map((u) => u.id)).toEqual(['bob']);
    expect(attempts.map((a) => a.userId)).toEqual(['bob']);
  });

  it('applique la limite anti-force-brute du login (même clé) avant de comparer', async () => {
    rateLimitMock.mockReturnValue({ success: false, retryAfterSeconds: 42 });
    const res = await del({ password: 'Alice-pass1' }); // bon mot de passe, mais bloqué
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(users).toHaveLength(2);
    expect(rateLimitMock).toHaveBeenCalledWith('login:alice@test.fr', 5, 15 * 60 * 1000);
  });

  it('est atomique : un échec en cours de transaction ne supprime rien', async () => {
    failTransaction = true;
    const res = await del({ password: 'Alice-pass1' });
    expect(res.status).toBe(500);
    expect(users).toHaveLength(2);
    expect(attempts).toHaveLength(3);
    expect(answers).toHaveLength(3);
  });
});
