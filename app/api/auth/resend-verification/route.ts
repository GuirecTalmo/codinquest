import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sendVerificationEmail } from '@/lib/auth-emails';
import { runInBackground } from '@/lib/background';
import { getClientIp, rateLimit } from '@/lib/rate-limit';
import { emailOnlySchema } from '@/lib/quiz/validations';

const GENERIC = 'Si un compte non vérifié existe pour cette adresse, un nouvel email de confirmation vient d\'être envoyé.';

/**
 * Renvoie l'email de confirmation. Réponse identique que le compte existe, soit
 * déjà vérifié ou non (pas d'énumération) ; le travail (recherche, jeton, envoi)
 * part en arrière-plan pour que le temps de réponse ne dépende pas du compte.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = emailOnlySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'Email invalide' }, { status: 400 });
  }
  const email = parsed.data.email.trim().toLowerCase();

  // Limites par IP ET par email, comptées que le compte existe ou non.
  const windowMs = 15 * 60 * 1000;
  const byIp = rateLimit(`resend:ip:${getClientIp(request)}`, 10, windowMs);
  const byEmail = rateLimit(`resend:email:${email}`, 3, windowMs);
  if (!byIp.success || !byEmail.success) {
    const retry = Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds);
    return NextResponse.json(
      { success: false, error: 'Trop de demandes, réessayez dans quelques minutes' },
      { status: 429, headers: { 'Retry-After': String(retry) } }
    );
  }

  runInBackground('resend-verification', async () => {
    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, emailVerified: true },
    });
    if (user && !user.emailVerified) {
      await sendVerificationEmail(user);
    }
  });

  return NextResponse.json({ success: true, message: GENERIC });
}
