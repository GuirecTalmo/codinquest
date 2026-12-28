import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  user: { findMany: vi.fn(), count: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ prisma }));

import { getLeaderboard, getUserRank } from '@/lib/data/leaderboard';

const row = (over: Record<string, unknown>) => ({
  id: 'u', name: null, email: 'secret.person@example.com', division: 'BRONZE',
  totalScore: 0, quizzesCompleted: 0, ...over,
});

beforeEach(() => vi.resetAllMocks());

describe('classement : email jamais exposé', () => {
  it("ne renvoie aucun champ email, ni l'adresse complète dans le payload", async () => {
    prisma.user.findMany.mockResolvedValue([
      row({ id: 'a', name: 'Alice' }),
      row({ id: 'b', name: null }),
    ]);
    prisma.user.count.mockResolvedValue(2);

    const page = await getLeaderboard({ skip: 0, limit: 10 });
    const json = JSON.stringify(page);

    for (const entry of page.leaderboard) expect(entry).not.toHaveProperty('email');
    expect(json).not.toContain('@');
    expect(json).not.toContain('example.com');
  });

  it("utilise le nom choisi, sinon un pseudonyme dérivé de l'email", async () => {
    prisma.user.findMany.mockResolvedValue([
      row({ id: 'a', name: 'Alice' }),
      row({ id: 'b', name: null }),
    ]);
    prisma.user.count.mockResolvedValue(2);
    const { leaderboard } = await getLeaderboard({ skip: 0, limit: 10 });
    expect(leaderboard.map((e) => e.name)).toEqual(['Alice', 'secret.person']);
  });
});

describe('classement : tri et rang', () => {
  it('trie par division, puis score, puis quiz complétés', async () => {
    prisma.user.findMany.mockResolvedValue([]);
    prisma.user.count.mockResolvedValue(0);
    await getLeaderboard({ skip: 0, limit: 10 });
    expect(prisma.user.findMany.mock.calls[0][0].orderBy).toEqual([
      { division: 'desc' },
      { totalScore: 'desc' },
      { quizzesCompleted: 'desc' },
    ]);
  });

  it('numérote les rangs en tenant compte du décalage de pagination et marque isCurrentUser', async () => {
    prisma.user.findMany.mockResolvedValue([row({ id: 'a' }), row({ id: 'b' })]);
    prisma.user.count.mockResolvedValue(30);
    const { leaderboard } = await getLeaderboard({ skip: 20, limit: 2, currentUserId: 'b' });
    expect(leaderboard.map((e) => [e.rank, e.isCurrentUser])).toEqual([[21, false], [22, true]]);
  });

  it('getUserRank compte les divisions strictement supérieures, puis score, puis quiz', async () => {
    prisma.user.findUnique.mockResolvedValue({ division: 'GOLD', totalScore: 50, quizzesCompleted: 4 });
    prisma.user.count
      .mockResolvedValueOnce(3) // divisions supérieures
      .mockResolvedValueOnce(2) // meilleur score, même division
      .mockResolvedValueOnce(1); // même score, plus de quiz
    expect(await getUserRank('me')).toBe(7);
    expect(prisma.user.count.mock.calls[0][0].where.division.in).toEqual([
      'PLATINE', 'DIAMOND', 'MASTER', 'CHALLENGER',
    ]);
  });

  it('getUserRank renvoie null pour un utilisateur inconnu', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    expect(await getUserRank('ghost')).toBeNull();
  });
});
