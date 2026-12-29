import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { consumeToken } from '@/lib/auth-tokens';
import { getClientIp, rateLimit } from '@/lib/rate-limit';

const MESSAGES = {
  invalid: 'Ce lien est invalide. Demandez un nouvel email de confirmation depuis la page de connexion.',
  expired: 'Ce lien a expiré. Demandez un nouvel email de confirmation depuis la page de connexion.',
  used: 'Ce lien a déjà été utilisé. Si votre compte est activé, connectez-vous directement.',
} as const;

/** Confirme l'email à partir du jeton du lien. Toujours une réponse JSON claire, jamais de 500 sur un jeton fautif. */
export async function POST(request: Request) {
  try {
    const { success, retryAfterSeconds } = rateLimit(`verify:${getClientIp(request)}`, 20, 15 * 60 * 1000);
    if (!success) {
      return NextResponse.json(
        { success: false, error: 'Trop de tentatives, réessayez dans quelques minutes' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
      );
    }

    const body = await request.json().catch(() => null);
    const token = body && typeof body === 'object' ? (body as { token?: unknown }).token : undefined;

    const result = await consumeToken(token, 'VERIFY_EMAIL');
    if (result.status !== 'ok') {
      return NextResponse.json(
        { success: false, code: result.status, error: MESSAGES[result.status] },
        { status: 400 }
      );
    }

    await prisma.user.updateMany({
      where: { id: result.userId, emailVerified: null },
      data: { emailVerified: new Date() },
    });

    return NextResponse.json({ success: true, message: 'Email confirmé, vous pouvez vous connecter.' });
  } catch (error) {
    console.error('Erreur lors de la vérification de l\'email:', error instanceof Error ? error.name : error);
    return NextResponse.json({ success: false, error: 'Une erreur est survenue, réessayez.' }, { status: 500 });
  }
}
