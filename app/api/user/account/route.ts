import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { rateLimit } from '@/lib/rate-limit';

const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Mot de passe requis'),
});

/**
 * Suppression du compte de l'utilisateur connecté (droit à l'effacement).
 * L'identité vient exclusivement de la session : aucun identifiant n'est lu
 * dans le corps de la requête, donc impossible de cibler le compte d'un autre.
 */
export async function DELETE(request: Request) {
  try {
    const session = await auth();
    const userId = session?.user?.id as string | undefined;
    if (!userId) {
      return NextResponse.json({ error: 'Non authentifié' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const parsed = deleteAccountSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Mot de passe requis' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, password: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'Utilisateur non trouvé' }, { status: 404 });
    }

    // Même compteur que la connexion (lib/auth.ts) : deviner le mot de passe
    // ici consomme les mêmes tentatives que sur la page de connexion, donc
    // cette route n’offre pas de contournement de la protection anti-force-brute.
    const { success, retryAfterSeconds } = rateLimit(
      `login:${user.email.toLowerCase()}`,
      5,
      15 * 60 * 1000
    );
    if (!success) {
      return NextResponse.json(
        { error: 'Trop de tentatives, réessayez dans quelques minutes' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
      );
    }

    const isPasswordValid = await bcrypt.compare(parsed.data.password, user.password);
    if (!isPasswordValid) {
      return NextResponse.json({ error: 'Mot de passe incorrect' }, { status: 403 });
    }

    // Suppression explicite, dans l'ordre des dépendances, en une transaction :
    // tout ou rien. (Le schéma a aussi des cascades, mais on ne s'y fie pas.)
    await prisma.$transaction(async (tx) => {
      await tx.userAnswer.deleteMany({ where: { attempt: { userId } } });
      await tx.quizAttempt.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Erreur lors de la suppression du compte:', error);
    return NextResponse.json(
      { error: 'Une erreur est survenue lors de la suppression du compte' },
      { status: 500 }
    );
  }
}
