import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { sendPasswordResetEmail } from '@/lib/auth-emails';
import { runInBackground } from '@/lib/background';
import { getClientIp, rateLimit } from '@/lib/rate-limit';
import { emailOnlySchema } from '@/lib/quiz/validations';

const GENERIC = 'Si un compte existe pour cette adresse, un email de réinitialisation vient d\'être envoyé.';

/**
 * Mot de passe oublié. Répond TOUJOURS la même chose que l'email existe ou non
 * (anti-énumération) : la recherche du compte et l'envoi se font en arrière-plan,
 * donc le temps de réponse est le même dans les deux cas.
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
  const byIp = rateLimit(`forgot:ip:${getClientIp(request)}`, 10, windowMs);
  const byEmail = rateLimit(`forgot:email:${email}`, 3, windowMs);
  if (!byIp.success || !byEmail.success) {
    const retry = Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds);
    return NextResponse.json(
      { success: false, error: 'Trop de demandes, réessayez dans quelques minutes' },
      { status: 429, headers: { 'Retry-After': String(retry) } }
    );
  }

  runInBackground('forgot-password', async () => {
    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true },
    });
    if (user) {
      await sendPasswordResetEmail(user);
    }
  });

  return NextResponse.json({ success: true, message: GENERIC });
}
