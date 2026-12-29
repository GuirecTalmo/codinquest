import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { createAuthDb, tokenFromText } from './helpers/fake-auth-db';

const state = vi.hoisted(() => ({
  prisma: null as unknown,
  sent: [] as { to: string; subject: string; text: string }[],
  sendFails: false,
}));
vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, { get: (_t, k) => (state.prisma as never)[k] }),
}));
// Capture des emails : jamais d'appel réseau.
vi.mock('@/lib/email', async (orig) => ({
  ...(await orig<typeof import('@/lib/email')>()),
  sendEmail: async (m: { to: string; subject: string; text: string }) => {
    if (state.sendFails) throw new Error('brevo down');
    state.sent.push(m);
  },
}));

import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as verifyEmail } from '@/app/api/auth/verify-email/route';
import { POST as resend } from '@/app/api/auth/resend-verification/route';
import { POST as forgot } from '@/app/api/auth/forgot-password/route';
import { POST as reset } from '@/app/api/auth/reset-password/route';
import { settleBackground } from '@/lib/background';
import { hashToken } from '@/lib/auth-tokens';

let ctx: ReturnType<typeof createAuthDb>;
let ipSeq = 0;
let ip: string;

function post(handler: (r: Request) => Promise<Response>, body: unknown, fromIp = ip) {
  return handler(
    new Request('http://test/api', {
      method: 'POST',
      headers: { 'x-forwarded-for': fromIp },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

async function addUser(email: string, opts: { verified: boolean; password?: string }) {
  return ctx.db.user.create({
    data: {
      email,
      password: bcrypt.hashSync(opts.password ?? 'Ancien-pass1', 4),
      emailVerified: opts.verified ? new Date() : null,
    },
  });
}

beforeEach(() => {
  ctx = createAuthDb();
  state.prisma = ctx.db;
  state.sent = [];
  state.sendFails = false;
  // Compteurs de rate limit remis à zéro entre les tests (état global en mémoire).
  (globalThis as unknown as { rateLimitBuckets?: Map<string, unknown> }).rateLimitBuckets?.clear();
  ip = `10.0.0.${++ipSeq}`;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('inscription', () => {
  it('crée un compte NON vérifié et envoie le lien de confirmation', async () => {
    const res = await post(signup, { email: 'nouveau@example.test', password: 'Motdepasse1' });
    expect(res.status).toBe(201);
    expect((await res.json()).emailSent).toBe(true);
    expect(ctx.state.users[0].emailVerified).toBeNull();
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0].to).toBe('nouveau@example.test');
    expect(state.sent[0].text).toContain('/auth/verify?token=');
    expect(ctx.state.tokens[0]).toMatchObject({ type: 'VERIFY_EMAIL' });
  });

  it('un échec d\'envoi n\'annule pas l\'inscription (emailSent=false, journal sans lien)', async () => {
    state.sendFails = true;
    const res = await post(signup, { email: 'nouveau@example.test', password: 'Motdepasse1' });
    expect(res.status).toBe(201);
    expect((await res.json()).emailSent).toBe(false);
    expect(ctx.state.users).toHaveLength(1);
  });
});

describe('vérification d\'email (lien)', () => {
  async function signedUp() {
    await post(signup, { email: 'nouveau@example.test', password: 'Motdepasse1' });
    return tokenFromText(state.sent[0].text);
  }

  it('un jeton valable vérifie le compte', async () => {
    const token = await signedUp();
    const res = await post(verifyEmail, { token });
    expect(res.status).toBe(200);
    expect(ctx.state.users[0].emailVerified).toBeInstanceOf(Date);
  });

  it('un jeton déjà utilisé est refusé (code used), sans 500', async () => {
    const token = await signedUp();
    await post(verifyEmail, { token });
    const res = await post(verifyEmail, { token });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('used');
  });

  it('un jeton expiré est refusé (code expired) et ne vérifie pas le compte', async () => {
    const token = await signedUp();
    ctx.state.tokens[0].expiresAt = new Date(Date.now() - 1000);
    const res = await post(verifyEmail, { token });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('expired');
    expect(ctx.state.users[0].emailVerified).toBeNull();
  });

  it('un mauvais jeton, un corps invalide ou sans jeton → 400 propre', async () => {
    await signedUp();
    expect((await (await post(verifyEmail, { token: 'a'.repeat(43) })).json()).code).toBe('invalid');
    expect((await post(verifyEmail, '{pas du json')).status).toBe(400);
    expect((await post(verifyEmail, {})).status).toBe(400);
    expect(ctx.state.users[0].emailVerified).toBeNull();
  });

  it('un jeton de réinitialisation ne vérifie pas l\'email', async () => {
    await addUser('a@example.test', { verified: false });
    await post(forgot, { email: 'a@example.test' });
    await settleBackground();
    const token = tokenFromText(state.sent[0].text);
    const res = await post(verifyEmail, { token });
    expect(res.status).toBe(400);
    expect(ctx.state.users[0].emailVerified).toBeNull();
  });

  it('limite les essais par IP (429)', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await post(verifyEmail, { token: 'a'.repeat(43) })).status;
    expect(last).toBe(429);
  });
});

describe('renvoi de l\'email de confirmation', () => {
  it('répond pareil pour un compte non vérifié, vérifié ou inexistant ; n\'envoie qu\'au non vérifié', async () => {
    await addUser('nonverifie@example.test', { verified: false });
    await addUser('verifie@example.test', { verified: true });
    const responses = [];
    for (const email of ['nonverifie@example.test', 'verifie@example.test', 'inconnu@example.test']) {
      const res = await post(resend, { email });
      responses.push({ status: res.status, body: await res.json() });
    }
    await settleBackground();
    expect(responses[1]).toEqual(responses[0]);
    expect(responses[2]).toEqual(responses[0]);
    expect(responses[0].status).toBe(200);
    expect(state.sent.map((m) => m.to)).toEqual(['nonverifie@example.test']);
  });

  it('limite par email (3) même depuis des IP différentes', async () => {
    await addUser('cible@example.test', { verified: false });
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await post(resend, { email: 'cible@example.test' }, `10.9.${ipSeq}.${i}`)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });

  it('limite par IP (10) même avec des emails différents', async () => {
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await post(resend, { email: `x${ipSeq}-${i}@example.test` })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});

describe('mot de passe oublié', () => {
  it('répond exactement la même chose que le compte existe ou non ; n\'envoie que pour un compte existant', async () => {
    await addUser('existe@example.test', { verified: true });
    const a = await post(forgot, { email: 'existe@example.test' });
    const b = await post(forgot, { email: 'absent@example.test' });
    await settleBackground();
    expect(a.status).toBe(b.status);
    expect(await a.json()).toEqual(await b.json());
    expect(state.sent.map((m) => m.to)).toEqual(['existe@example.test']);
    expect(state.sent[0].text).toContain('/auth/reset-password?token=');
    expect(ctx.state.tokens).toHaveLength(1);
  });

  it('même réponse quand l\'envoi échoue (rien ne fuit)', async () => {
    await addUser('existe@example.test', { verified: true });
    state.sendFails = true;
    const a = await post(forgot, { email: 'existe@example.test' });
    const b = await post(forgot, { email: 'absent@example.test' });
    await settleBackground();
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual(await b.json());
  });

  it('ne dépend pas de la latence d\'envoi (la réponse n\'attend pas Brevo)', async () => {
    await addUser('existe@example.test', { verified: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    state.prisma = {
      ...ctx.db,
      user: {
        ...ctx.db.user,
        findFirst: async (args: never) => {
          await gate; // recherche lente : la réponse ne doit pas l'attendre
          return ctx.db.user.findFirst(args);
        },
      },
    };
    const res = await post(forgot, { email: 'existe@example.test' });
    expect(res.status).toBe(200); // reçu alors que la tâche de fond est encore bloquée
    expect(state.sent).toHaveLength(0);
    release();
    await settleBackground();
    expect(state.sent).toHaveLength(1);
  });

  it('limite par email (3) et par IP (10)', async () => {
    const byEmail = [];
    for (let i = 0; i < 4; i++) {
      byEmail.push((await post(forgot, { email: 'cible@example.test' }, `10.8.${ipSeq}.${i}`)).status);
    }
    expect(byEmail).toEqual([200, 200, 200, 429]);
    const byIp = [];
    for (let i = 0; i < 11; i++) byIp.push((await post(forgot, { email: `y${ipSeq}-${i}@example.test` })).status);
    expect(byIp[9]).toBe(200);
    expect(byIp[10]).toBe(429);
  });

  it('refuse un email mal formé (400) sans rien envoyer', async () => {
    expect((await post(forgot, { email: 'pas-un-email' })).status).toBe(400);
    expect((await post(forgot, '{oups')).status).toBe(400);
    await settleBackground();
    expect(state.sent).toHaveLength(0);
  });
});

describe('réinitialisation du mot de passe', () => {
  async function requestReset(email: string) {
    await post(forgot, { email }, `10.7.${++ipSeq}.1`);
    await settleBackground();
    return tokenFromText(state.sent[state.sent.length - 1].text);
  }

  it('applique le nouveau mot de passe (hash bcrypt), marque le jeton utilisé, et refuse un second usage', async () => {
    await addUser('a@example.test', { verified: true });
    const token = await requestReset('a@example.test');
    const res = await post(reset, { token, password: 'Nouveau-pass1' });
    expect(res.status).toBe(200);
    const user = ctx.state.users[0];
    expect(user.password).not.toBe('Nouveau-pass1');
    expect(await bcrypt.compare('Nouveau-pass1', user.password)).toBe(true);
    expect(await bcrypt.compare('Ancien-pass1', user.password)).toBe(false);
    expect(ctx.state.tokens[0].usedAt).toBeInstanceOf(Date);

    const again = await post(reset, { token, password: 'Autre-pass1' });
    expect(again.status).toBe(400);
    expect((await again.json()).code).toBe('used');
    expect(await bcrypt.compare('Nouveau-pass1', ctx.state.users[0].password)).toBe(true);
  });

  it('refuse un jeton expiré ou faux et ne change pas le mot de passe', async () => {
    await addUser('a@example.test', { verified: true });
    const token = await requestReset('a@example.test');
    const before = ctx.state.users[0].password;
    ctx.state.tokens[0].expiresAt = new Date(Date.now() - 1000);
    const expired = await post(reset, { token, password: 'Nouveau-pass1' });
    expect((await expired.json()).code).toBe('expired');
    const wrong = await post(reset, { token: 'z'.repeat(43), password: 'Nouveau-pass1' });
    expect((await wrong.json()).code).toBe('invalid');
    expect(ctx.state.users[0].password).toBe(before);
  });

  it('applique les mêmes règles de mot de passe que l\'inscription et ne consomme pas le jeton si refusé', async () => {
    await addUser('a@example.test', { verified: true });
    const token = await requestReset('a@example.test');
    for (const bad of ['court1A', 'toutenminuscule1', 'TOUTENMAJUSCULE1', 'SansChiffreIci']) {
      const res = await post(reset, { token, password: bad });
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('validation');
    }
    expect(ctx.state.tokens[0].usedAt).toBeNull();
    expect((await post(reset, { token, password: 'Valide-pass1' })).status).toBe(200);
  });

  it('invalide les autres jetons de réinitialisation de l\'utilisateur (mais pas ceux d\'un autre)', async () => {
    await addUser('a@example.test', { verified: true });
    await addUser('b@example.test', { verified: true });
    // Insère deux jetons actifs pour A (cas de figure hors flux normal) et un pour B.
    const { issueToken } = await import('@/lib/auth-tokens');
    const t1 = await issueToken('u1', 'RESET_PASSWORD', ctx.db as never);
    ctx.state.tokens[0].usedAt = null;
    const t2raw = 'second-jeton-actif-a-pour-test-0123456789';
    ctx.state.tokens.push({
      id: 'extra', userId: 'u1', type: 'RESET_PASSWORD', tokenHash: hashToken(t2raw),
      expiresAt: new Date(Date.now() + 3600_000), usedAt: null, createdAt: new Date(),
    });
    const tB = await issueToken('u2', 'RESET_PASSWORD', ctx.db as never);

    expect((await post(reset, { token: t1, password: 'Nouveau-pass1' })).status).toBe(200);
    // L'autre jeton actif d'A est désormais inutilisable.
    expect((await (await post(reset, { token: t2raw, password: 'Autre-pass1X' })).json()).code).toBe('used');
    // Le jeton de B est intact.
    expect((await post(reset, { token: tB, password: 'Celui-de-B1' })).status).toBe(200);
  });

  it('une réinitialisation réussie vérifie aussi l\'email', async () => {
    await addUser('a@example.test', { verified: false });
    const token = await requestReset('a@example.test');
    await post(reset, { token, password: 'Nouveau-pass1' });
    expect(ctx.state.users[0].emailVerified).toBeInstanceOf(Date);
  });

  it('est atomique : si la mise à jour échoue, le jeton n\'est pas brûlé', async () => {
    await addUser('a@example.test', { verified: true });
    const token = await requestReset('a@example.test');
    const realUpdate = ctx.db.user.update;
    ctx.db.user.update = async () => { throw new Error('boom'); };
    const res = await post(reset, { token, password: 'Nouveau-pass1' });
    ctx.db.user.update = realUpdate;
    expect(res.status).toBe(500);
    expect(ctx.state.tokens[0].usedAt).toBeNull();
    expect((await post(reset, { token, password: 'Nouveau-pass1' })).status).toBe(200);
  });

  it('limite par IP (429)', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await post(reset, { token: 'a'.repeat(43), password: 'Valide-pass1' })).status;
    expect(last).toBe(429);
  });
});
