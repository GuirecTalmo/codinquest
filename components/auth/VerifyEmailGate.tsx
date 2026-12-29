import { AuthShell } from './AuthShell';
import { ResendVerification } from './ResendVerification';

/** Affiché à la place du dashboard pour un compte dont l'email n'est pas vérifié. */
export function VerifyEmailGate({ email }: { email: string }) {
  return (
    <AuthShell title="Activez votre compte" subtitle="Vous devez confirmer votre adresse pour jouer.">
      <div className="space-y-6">
        <p className="text-text-secondary text-sm">
          Cliquez sur le lien de l&apos;email envoyé à l&apos;inscription (valable 24 heures), puis reconnectez-vous.
        </p>
        <ResendVerification email={email} />
      </div>
    </AuthShell>
  );
}
