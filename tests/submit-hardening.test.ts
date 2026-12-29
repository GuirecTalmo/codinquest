import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeUser } from './helpers/fake-db';

const state = vi.hoisted(() => ({ prisma: null as unknown }));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'u1' } }) }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: () => ({ success: true, retryAfterSeconds: 0 }) }));

import { POST } from '@/app/api/quiz/[id]/submit/route';

// Quiz A : q1 (good/bad). Quiz B (autre quiz) : qB / ansB.
const quizA = {
  id: 'quizA',
  passingScore: 70,
  level: { minDivision: 'BRONZE' },
  questions: [
    {
      id: 'q1', points: 10, explanation: null,
      answers: [{ id: 'good', isCorrect: true }, { id: 'bad', isCorrect: false }],
    },
    {
      id: 'q2', points: 10, explanation: null,
      answers: [{ id: 'good2', isCorrect: true }, { id: 'bad2', isCorrect: false }],
    },
  ],
};

let db: ReturnType<typeof createFakeDb>;

beforeEach(() => {
  const user: FakeUser = {
    id: 'u1', division: 'BRONZE', divisionPoints: 0, totalScore: 0, quizzesCompleted: 0,
  };
  db = createFakeDb(user, quizA);
  state.prisma = db.prisma;
});

function call(body: BodyInit) {
  return POST(
    new Request('http://test/api', { method: 'POST', body }),
    { params: Promise.resolve({ id: 'quizA' }) },
  );
}
const send = (answers: unknown) => call(JSON.stringify({ answers }));

describe('corps mal formé -> 400 (pas 500)', () => {
  it('JSON invalide', async () => {
    const res = await call('{pas du json');
    expect(res.status).toBe(400);
    expect(db.attempts).toHaveLength(0);
  });
  it('corps vide', async () => {
    expect((await call('')).status).toBe(400);
  });
  it('JSON valide mais forme incorrecte', async () => {
    expect((await call('null')).status).toBe(400);
    expect((await call('{"answers":"x"}')).status).toBe(400);
  });
});

describe("ids n'appartenant pas au quiz -> 400, aucune tentative", () => {
  const cases: [string, unknown][] = [
    ['questionId inconnu / d\'un autre quiz', [{ questionId: 'qB', answerId: 'good' }]],
    ['answerId inconnu / d\'un autre quiz', [{ questionId: 'q1', answerId: 'ansB' }]],
    ['answerId d\'une autre question du même quiz', [{ questionId: 'q1', answerId: 'good2' }]],
    ['même question envoyée deux fois', [
      { questionId: 'q1', answerId: 'bad' }, { questionId: 'q1', answerId: 'good' },
    ]],
  ];
  it.each(cases)('%s', async (_n, answers) => {
    const res = await send(answers);
    expect(res.status).toBe(400);
    expect(db.attempts).toHaveLength(0);
    expect(db.userAnswers).toHaveLength(0);
    expect(db.user).toMatchObject({ totalScore: 0, quizzesCompleted: 0, divisionPoints: 0 });
  });

  it('une soumission valide passe toujours (score côté serveur)', async () => {
    const res = await send([
      { questionId: 'q1', answerId: 'good' }, { questionId: 'q2', answerId: 'good2' },
    ]);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ isPassed: true, score: 100, pointsEarned: 20 });
    expect(db.attempts).toHaveLength(1);
  });

  it('un tableau vide (timer expiré) reste accepté', async () => {
    const res = await send([]);
    expect(res.status).toBe(200);
    expect((await res.json()).isPassed).toBe(false);
  });
});

describe('course : deux envois simultanés réussis du même quiz', () => {
  it('une seule réussite compte (score, série, quiz complétés)', async () => {
    const good = [
      { questionId: 'q1', answerId: 'good' }, { questionId: 'q2', answerId: 'good2' },
    ];
    const [r1, r2] = await Promise.all([send(good), send(good)]);
    const bodies = [await r1.json(), await r2.json()];
    expect(bodies.filter((b) => b.wasAlreadyMastered === false)).toHaveLength(1);
    expect(db.user).toMatchObject({ totalScore: 20, quizzesCompleted: 1, divisionPoints: 1 });
    expect(db.attempts).toHaveLength(2); // l'historique garde les deux
  });

  it('cinq envois simultanés ne promeuvent pas (3 points de série farmés)', async () => {
    const good = [
      { questionId: 'q1', answerId: 'good' }, { questionId: 'q2', answerId: 'good2' },
    ];
    await Promise.all([1, 2, 3, 4, 5].map(() => send(good)));
    expect(db.user).toMatchObject({ division: 'BRONZE', divisionPoints: 1, quizzesCompleted: 1 });
  });
});
