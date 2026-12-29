import { prisma } from './prisma';
import { issueToken } from './auth-tokens';
import { passwordResetEmail, sendEmail, verificationEmail } from './email';

function baseUrl(): string {
  const url = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
  return url.replace(/\/+$/, '');
}

/** Crée un jeton de vérification (24 h) et envoie le lien /auth/verify?token=... */
export async function sendVerificationEmail(user: { id: string; email: string }): Promise<void> {
  const token = await issueToken(user.id, 'VERIFY_EMAIL', prisma);
  await sendEmail(verificationEmail(user.email, `${baseUrl()}/auth/verify?token=${token}`));
}

/** Crée un jeton de réinitialisation (1 h) et envoie le lien /auth/reset-password?token=... */
export async function sendPasswordResetEmail(user: { id: string; email: string }): Promise<void> {
  const token = await issueToken(user.id, 'RESET_PASSWORD', prisma);
  await sendEmail(passwordResetEmail(user.email, `${baseUrl()}/auth/reset-password?token=${token}`));
}
