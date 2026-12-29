import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { consumeToken } from '@/lib/auth-tokens';
import { getClientIp, rateLimit } from '@/lib/rate-limit';
import { resetPasswordSchema } from '@/lib/quiz/validations';

const MESSAGES = {
  invalid: 'Ce lien est invalide. Refaites une demande de réinitialisation.',
  expired: 'Ce lien a expiré (validité 1 heure). Refaites une demande de réinitialisation.',
  used: 'Ce lien a déjà été utilisé. Refaites une demande de réinitialisation si besoin.',
} as const;

/** Applique le nouveau mot de passe si le jeton est valable (usage unique, 1 h). */
export async function POST(request: Request) {
  try {
    const { success, retryAfterSeconds } = rateLimit(`reset:${getClientIp(request)}`, 10, 15 * 60 * 1000);
    if (!success) {
      return NextResponse.json(
        { success: false, error: 'Trop de tentatives, réessayez dans quelques minutes' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = resetPasswordSchema.safeParse(body);
    if (!parsed.success) {
      // Mêmes règles de mot de passe que l'inscription : on renvoie le premier message de règle.
      const message = parsed.error.issues[0]?.message ?? 'Données invalides';
      return NextResponse.json({ success: false, code: 'validation', error: message }, { status: 400 });
    }
    const { token, password } = parsed.data;

    const hashed = await bcrypt.hash(password, 10);

    // Tout ou rien : jeton consommé, mot de passe changé, autres jetons invalidés.
    const result = await prisma.$transaction(async (tx) => {
      const consumed = await consumeToken(token, 'RESET_PASSWORD', tx);
      if (consumed.status !== 'ok') return consumed;

      const user = await tx.user.findUnique({
        where: { id: consumed.userId },
        select: { emailVerified: true },
      });
      await tx.user.update({
        where: { id: consumed.userId },
        data: {
          password: hashed,
          // Le propriétaire a prouvé l'accès à sa boîte mail.
          ...(user?.emailVerified ? {} : { emailVerified: new Date() }),
        },
      });
      // Invalide tous les autres jetons de réinitialisation de cet utilisateur.
      await tx.authToken.updateMany({
        where: { userId: consumed.userId, type: 'RESET_PASSWORD', usedAt: null },
        data: { usedAt: new Date() },
      });
      return consumed;
    });

    if (result.status !== 'ok') {
      return NextResponse.json(
        { success: false, code: result.status, error: MESSAGES[result.status] },
        { status: 400 }
      );
    }
    return NextResponse.json({ success: true, message: 'Mot de passe modifié, vous pouvez vous connecter.' });
  } catch (error) {
    console.error('Erreur lors de la réinitialisation du mot de passe:', error instanceof Error ? error.name : error);
    return NextResponse.json({ success: false, error: 'Une erreur est survenue, réessayez.' }, { status: 500 });
  }
}
