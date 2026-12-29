import { prisma } from './prisma';

/** Un compte non vérifié ne peut pas jouer : à appeler dans les routes de jeu, session ou non. */
export async function isEmailVerified(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { emailVerified: true },
  });
  return Boolean(user?.emailVerified);
}
