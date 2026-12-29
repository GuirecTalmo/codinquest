import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeUser } from './helpers/fake-db';

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'u1' } }) }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: () => ({ success: true, retryAfterSeconds: 0 }) }));

import { POST } from '@/app/api/quiz/[id]/submit/route';
import { getQuizForUser } from '@/lib/data/quiz';

const quizA = {
  id: 'quizA',
  passingScore: 70,
  level: { minDivision: 'BRONZE' },
  questions: [
    { id: 'q1', points: 10, explanation: null, answers: [{ id: 'good', isCorrect: true }, { id: 'bad', isCorrect: false }] },
  ],
};

function submit() {
  return POST(
    new Request('http://test/api', { method: 'POST', body: JSON.stringify({ answers: [{ questionId: 'q1', answerId: 'good' }] }) }),
    { params: Promise.resolve({ id: 'quizA' }) },
  );
}

const base: FakeUser = { id: 'u1', division: 'BRONZE', divisionPoints: 0, totalScore: 0, quizzesCompleted: 0 };

describe('compte non vérifié : pas de jeu, même avec une session', () => {
  it('soumission de quiz refusée (403), rien d\'enregistré', async () => {
    const db = createFakeDb({ ...base, emailVerified: null }, quizA);
    state.prisma = db.prisma;
    const res = await submit();
    expect(res.status).toBe(403);
    expect(db.attempts).toHaveLength(0);
    expect(db.user.quizzesCompleted).toBe(0);
  });

  it('soumission acceptée pour un compte vérifié', async () => {
    const db = createFakeDb({ ...base, emailVerified: new Date() }, quizA);
    state.prisma = db.prisma;
    expect((await submit()).status).toBe(200);
  });

  describe('démarrage (getQuizForUser)', () => {
    const quizRow = {
      id: 'quizA', title: 'T', description: null, difficulty: 'EASY', timeLimit: null, passingScore: 70,
      level: { id: 'l1', name: 'N', order: 1, minDivision: 'BRONZE' },
      questions: [],
    };
    function mockDb(emailVerified: Date | null) {
      state.prisma = {
        quiz: { findUnique: async () => quizRow },
        user: { findUnique: async () => ({ division: 'BRONZE', emailVerified }) },
        quizAttempt: { findMany: async () => [] },
      };
    }
    beforeEach(() => vi.clearAllMocks());

    it('refuse le démarrage pour un compte non vérifié', async () => {
      mockDb(null);
      expect(await getQuizForUser('quizA', 'u1')).toEqual({ status: 'unverified' });
    });
    it('autorise le démarrage pour un compte vérifié', async () => {
      mockDb(new Date());
      expect((await getQuizForUser('quizA', 'u1')).status).toBe('ok');
    });
  });
});
