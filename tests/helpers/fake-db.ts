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
  /** Absent = compte vérifié (cas par défaut des tests de jeu) ; null = non vérifié. */
  emailVerified?: Date | null;
}

interface Attempt { id: string; userId: string; quizId: string; isPassed: boolean }

// Laisse la main aux autres flux : sans cela, deux requêtes concurrentes
// s'exécuteraient l'une après l'autre et masqueraient toute course.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function createFakeDb(user: FakeUser, quiz: unknown) {
  // `attempts` ne contient que les tentatives VALIDÉES (commit), comme en
  // READ COMMITTED : une tentative créée dans une transaction en cours n'est
  // visible que de cette transaction.
  const attempts: Attempt[] = [];
  const userAnswers: { attemptId: string; questionId: string; answerId: string }[] = [];
  let seq = 0;
  // Verrou de ligne utilisateur (SELECT ... FOR UPDATE) : file d'attente.
  let userLock: Promise<void> = Promise.resolve();

  const pickUser = (select?: Record<string, boolean>) =>
    select
      ? Object.fromEntries(Object.keys(select).map((k) => [
          k,
          k === 'emailVerified' && user.emailVerified === undefined
            ? new Date()
            : (user as unknown as Record<string, unknown>)[k],
        ]))
      : { ...user };

  const makeTx = (pending: Attempt[], onLock: (release: () => void) => void) => ({
    $queryRaw: async () => {
      // Seul usage dans la route : verrouiller la ligne de l'utilisateur.
      const previous = userLock;
      let release!: () => void;
      userLock = new Promise<void>((resolve) => (release = resolve));
      await previous;
      onLock(release);
      return [{ id: user.id }];
    },
    quizAttempt: {
      create: async ({ data }: { data: Omit<Attempt, 'id'> }) => {
        await tick();
        const attempt = { id: `att${++seq}`, ...data };
        pending.push(attempt);
        return attempt;
      },
      findFirst: async ({ where }: { where: Partial<Attempt> & { id?: { not: string } } }) => {
        await tick();
        return (
          [...attempts, ...pending].find(
            (a) =>
              a.userId === where.userId &&
              a.quizId === where.quizId &&
              a.isPassed === where.isPassed &&
              a.id !== where.id?.not,
          ) ?? null
        );
      },
    },
    userAnswer: {
      createMany: async ({ data }: { data: { attemptId: string; questionId: string; answerId: string }[] }) => {
        await tick();
        userAnswers.push(...data);
        return { count: data.length };
      },
    },
    user: {
      update: async ({ data, select }: { data: Record<string, unknown>; select?: Record<string, boolean> }) => {
        await tick();
        for (const [key, value] of Object.entries(data)) {
          const inc = (value as { increment?: number } | undefined)?.increment;
          const u = user as unknown as Record<string, unknown>;
          u[key] = inc !== undefined ? (u[key] as number) + inc : value;
        }
        return pickUser(select);
      },
    },
  });

  const prisma = {
    quiz: { findUnique: async () => quiz },
    user: { findUnique: async ({ select }: { select?: Record<string, boolean> }) => pickUser(select) },
    $transaction: async <T>(fn: (t: ReturnType<typeof makeTx>) => Promise<T>) => {
      const pending: Attempt[] = [];
      let release: (() => void) | undefined;
      const tx = makeTx(pending, (r) => (release = r));
      try {
        const result = await fn(tx);
        attempts.push(...pending); // commit
        return result;
      } finally {
        release?.(); // le verrou tombe à la fin de la transaction
      }
    },
  };

  return { prisma, user, attempts, userAnswers };
}
