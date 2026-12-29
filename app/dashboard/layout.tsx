import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { isEmailVerified } from '@/lib/verified';
import { DashboardShell } from '@/components/DashboardShell';
import { VerifyEmailGate } from '@/components/auth/VerifyEmailGate';

// Un compte non vérifié ne peut pas jouer : le contenu du dashboard est
// remplacé par la demande de confirmation d'email. (Les routes de jeu et
// getQuizForUser refusent aussi, indépendamment de ce layout.)
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect('/auth/signin');
  }

  const verified = await isEmailVerified(session.user.id as string);
  if (!verified) {
    return <VerifyEmailGate email={session.user.email ?? ''} />;
  }

  return <DashboardShell>{children}</DashboardShell>;
}
