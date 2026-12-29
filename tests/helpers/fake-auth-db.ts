// Faux Prisma en mémoire pour les utilisateurs et les jetons d'authentification.
// Aucune connexion réelle. Le comportement « onDelete: Cascade » n'est PAS
// simulé ici : il est vérifié sur un vrai Postgres (tests/integration).
export interface FakeUserRow {
  id: string;
  email: string;
  password: string;
  name: string | null;
  emailVerified: Date | null;
}
export interface FakeTokenRow {
  id: string;
  userId: string;
  type: 'VERIFY_EMAIL' | 'RESET_PASSWORD';
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

type Where = Record<string, unknown>;

function matches(row: Record<string, unknown>, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { equals?: string; mode?: string };
      if (c.equals !== undefined) {
        return c.mode === 'insensitive'
          ? String(value).toLowerCase() === c.equals.toLowerCase()
          : value === c.equals;
      }
    }
    return value === cond;
  });
}

export function createAuthDb() {
  const state = { users: [] as FakeUserRow[], tokens: [] as FakeTokenRow[] };
  let seq = 0;

  const db = {
    user: {
      findFirst: async ({ where }: { where: Where }) =>
        state.users.find((u) => matches(u as never, where)) ?? null,
      findUnique: async ({ where }: { where: Where }) =>
        state.users.find((u) => matches(u as never, where)) ?? null,
      create: async ({ data }: { data: Partial<FakeUserRow> & { email: string; password: string } }) => {
        const row: FakeUserRow = { id: `u${++seq}`, name: null, emailVerified: null, ...data };
        state.users.push(row);
        return row;
      },
      update: async ({ where, data }: { where: Where; data: Partial<FakeUserRow> }) => {
        const row = state.users.find((u) => matches(u as never, where));
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }: { where: Where; data: Partial<FakeUserRow> }) => {
        const rows = state.users.filter((u) => matches(u as never, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    authToken: {
      create: async ({ data }: { data: Omit<FakeTokenRow, 'id' | 'createdAt' | 'usedAt'> }) => {
        const row: FakeTokenRow = { id: `t${++seq}`, createdAt: new Date(), usedAt: null, ...data };
        if (state.tokens.some((t) => t.tokenHash === row.tokenHash)) throw new Error('unique tokenHash');
        state.tokens.push(row);
        return row;
      },
      // Copie : comme Prisma, on ne rend pas la ligne stockée elle-même (sinon deux
      // appels concurrents verraient la mutation l'un de l'autre et masqueraient une course).
      findUnique: async ({ where }: { where: Where }) => {
        const row = state.tokens.find((t) => matches(t as never, where));
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: { where: Where; data: Partial<FakeTokenRow> }) => {
        const rows = state.tokens.filter((t) => matches(t as never, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
    },
    // Tout ou rien : l'état est restauré si le callback lève.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const snapshot = {
        users: state.users.map((u) => ({ ...u })),
        tokens: state.tokens.map((t) => ({ ...t })),
      };
      try {
        return await fn(db);
      } catch (e) {
        state.users = snapshot.users;
        state.tokens = snapshot.tokens;
        throw e;
      }
    },
  };

  return { db, state };
}

/** Extrait le jeton du lien (…?token=XXX) contenu dans le texte d'un email capturé. */
export function tokenFromText(text: string): string {
  const match = text.match(/[?&]token=([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('aucun lien avec jeton dans le message');
  return match[1];
}
