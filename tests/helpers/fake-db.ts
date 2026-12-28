// Faux Prisma en mémoire, limité à ce que la route de soumission utilise.
// Aucune connexion réelle : tout l'état vit dans cet objet.
export type Div =
  | 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINE' | 'DIAMOND' | 'MASTER' | 'CHALLENGER';

export interface FakeUser {
  id: string;
  division: Div;
  divisionPoints: number;
  totalScore: number;
  quizzesCompleted: number;
}

interface Attempt { id: string; userId: string; quizId: string; isPassed: boolean }

export function createFakeDb(user: FakeUser, quiz: unknown) {
  const attempts: Attempt[] = [];
  let seq = 0;

  const pickUser = (select?: Record<string, boolean>) =>
    select
      ? Object.fromEntries(Object.keys(select).map((k) => [k, (user as unknown as Record<string, unknown>)[k]]))
      : { ...user };

  const tx = {
    quizAttempt: {
      create: async ({ data }: { data: Omit<Attempt, 'id'> }) => {
        const attempt = { id: `att${++seq}`, ...data };
        attempts.push(attempt);
        return attempt;
      },
      findFirst: async ({ where }: { where: Partial<Attempt> & { id?: { not: string } } }) =>
        attempts.find(
          (a) =>
            a.userId === where.userId &&
            a.quizId === where.quizId &&
            a.isPassed === where.isPassed &&
            a.id !== where.id?.not,
        ) ?? null,
    },
    userAnswer: { createMany: async () => ({ count: 0 }) },
    user: {
      update: async ({ data, select }: { data: Record<string, unknown>; select?: Record<string, boolean> }) => {
        for (const [key, value] of Object.entries(data)) {
          const inc = (value as { increment?: number } | undefined)?.increment;
          const u = user as unknown as Record<string, unknown>;
          u[key] = inc !== undefined ? (u[key] as number) + inc : value;
        }
        return pickUser(select);
      },
    },
  };

  const prisma = {
    quiz: { findUnique: async () => quiz },
    user: { findUnique: async ({ select }: { select?: Record<string, boolean> }) => pickUser(select) },
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };

  return { prisma, user, attempts };
}
