import { createHash, randomBytes } from 'node:crypto';
import type { AuthTokenType, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from './prisma';

// Durées de validité : 24 h pour la vérification d'email, 1 h pour la
// réinitialisation de mot de passe.
export const TOKEN_TTL_MS: Record<AuthTokenType, number> = {
  VERIFY_EMAIL: 24 * 60 * 60 * 1000,
  RESET_PASSWORD: 60 * 60 * 1000,
};

type Db = PrismaClient | Prisma.TransactionClient;

export type ConsumeResult =
  | { status: 'ok'; userId: string }
  | { status: 'invalid' | 'expired' | 'used' };

/** Seul ce hash SHA-256 est stocké en base : une fuite de la table ne donne aucun lien valide. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Crée un jeton (32 octets aléatoires) et renvoie sa valeur en clair, à
 * mettre dans le lien envoyé par email. Les jetons non utilisés du même type
 * pour cet utilisateur sont invalidés : seul le dernier lien envoyé fonctionne.
 */
export async function issueToken(userId: string, type: AuthTokenType, db: Db = prisma): Promise<string> {
  const raw = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.authToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: now },
  });
  await db.authToken.create({
    data: {
      userId,
      type,
      tokenHash: hashToken(raw),
      expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[type]),
    },
  });
  return raw;
}

/**
 * Consomme un jeton (usage unique). Le marquage « utilisé » est un
 * UPDATE conditionnel (usedAt IS NULL) : deux requêtes simultanées avec le
 * même jeton ne peuvent pas réussir toutes les deux.
 */
export async function consumeToken(raw: unknown, type: AuthTokenType, db: Db = prisma): Promise<ConsumeResult> {
  if (typeof raw !== 'string' || raw.length < 20 || raw.length > 200) {
    return { status: 'invalid' };
  }
  const token = await db.authToken.findUnique({ where: { tokenHash: hashToken(raw) } });
  if (!token || token.type !== type) return { status: 'invalid' };
  if (token.usedAt) return { status: 'used' };
  if (token.expiresAt.getTime() <= Date.now()) return { status: 'expired' };

  const claimed = await db.authToken.updateMany({
    where: { id: token.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count !== 1) return { status: 'used' };
  return { status: 'ok', userId: token.userId };
}
