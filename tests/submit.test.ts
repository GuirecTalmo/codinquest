import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeUser } from './helpers/fake-db';

// Modules d'infrastructure mockés : ni Prisma réel, ni NextAuth, ni dotenv.
const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'u1' } }) }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: () => ({ success: true, retryAfterSeconds: 0 }) }));

import { POST } from '@/app/api/quiz/[id]/submit/route';

// Un quiz d'1 question (10 pts), passingScore 70 : bonne réponse = réussite.
function quizFor(id: string) {
  return {
    id,
    passingScore: 70,
    level: { minDivision: 'BRONZE' },
    questions: [{ id: 'q1', points: 10, explanation: null, answers: [{ id: 'good', isCorrect: true }, { id: 'bad', isCorrect: false }] }],
  };
}

let db: ReturnType<typeof createFakeDb>;

function setup(overrides: Partial<FakeUser> = {}) {
  const user: FakeUser = {
    id: 'u1', division: 'BRONZE', divisionPoints: 0, totalScore: 0, quizzesCompleted: 0,
    ...overrides,
  };
  db = createFakeDb(user, quizFor('quizA'));
  state.prisma = db.prisma;
}

async function submit(quizId: string, correct: boolean) {
  // Le fake renvoie toujours le même quiz ; on simule plusieurs quiz via quizId.
  (db.prisma.quiz as { findUnique: unknown }).findUnique = async () => quizFor(quizId);
  const res = await POST(
    new Request('http://test/api', {
      method: 'POST',
      body: JSON.stringify({ answers: [{ questionId: 'q1', answerId: correct ? 'good' : 'bad' }] }),
    }),
    { params: Promise.resolve({ id: quizId }) },
  );
  return { status: res.status, body: await res.json() };
}

beforeEach(() => setup());

describe('première réussite seule compte', () => {
  it('compte score, quiz complété et point de série à la première réussite', async () => {
    const { body } = await submit('quizA', true);
    expect(body.wasAlreadyMastered).toBe(false);
    expect(db.user).toMatchObject({ totalScore: 10, quizzesCompleted: 1, divisionPoints: 1 });
  });

  it('ne change aucune stat agrégée en rejouant un quiz déjà réussi', async () => {
    await submit('quizA', true);
    const before = { ...db.user };
    const { body } = await submit('quizA', true);
    expect(body.wasAlreadyMastered).toBe(true);
    expect(db.user).toEqual(before);
    expect(db.attempts).toHaveLength(2); // l'historique, lui, garde la tentative
  });

  it('un échec en rejouant un quiz maîtrisé ne casse pas la série', async () => {
    await submit('quizA', true);
    await submit('quizA', false);
    expect(db.user.divisionPoints).toBe(1);
  });
});

describe('promotion = 3 réussites consécutives', () => {
  it('ne promeut pas à 2 réussites', async () => {
    await submit('q1', true);
    const { body } = await submit('q2', true);
    expect(db.user).toMatchObject({ division: 'BRONZE', divisionPoints: 2 });
    expect(body.division).toBeUndefined();
  });

  it('promeut à la 3e réussite sur des quiz distincts et remet la série à 0', async () => {
    await submit('q1', true);
    await submit('q2', true);
    const { body } = await submit('q3', true);
    expect(body.division).toBe('SILVER');
    expect(db.user).toMatchObject({ division: 'SILVER', divisionPoints: 0, quizzesCompleted: 3 });
  });

  it('rejouer le même quiz ne fait pas progresser vers la promotion', async () => {
    for (let i = 0; i < 5; i++) await submit('quizA', true);
    expect(db.user).toMatchObject({ division: 'BRONZE', divisionPoints: 1 });
  });

  it('un échec sur un quiz jamais réussi remet la série à 0', async () => {
    await submit('q1', true);
    await submit('q2', true);
    await submit('q3', false);
    expect(db.user).toMatchObject({ division: 'BRONZE', divisionPoints: 0 });
  });

  it('ne dépasse pas CHALLENGER', async () => {
    setup({ division: 'CHALLENGER', divisionPoints: 2 });
    const { body } = await submit('q9', true);
    expect(body.division).toBeUndefined();
    expect(db.user.division).toBe('CHALLENGER');
  });
});

describe('division relue en base (jamais depuis la session)', () => {
  it('refuse un quiz dont le niveau exige une division supérieure à celle en base', async () => {
    (db.prisma.quiz as { findUnique: unknown }).findUnique = async () => ({
      ...quizFor('quizGold'),
      level: { minDivision: 'GOLD' },
    });
    // La session mockée ne contient que { id } : seule la base fait foi.
    const res = await POST(
      new Request('http://test/api', {
        method: 'POST',
        body: JSON.stringify({ answers: [{ questionId: 'q1', answerId: 'good' }] }),
      }),
      { params: Promise.resolve({ id: 'quizGold' }) },
    );
    expect(res.status).toBe(403);
    expect(db.attempts).toHaveLength(0);
  });
});
