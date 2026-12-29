'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PixelIcon } from '@/components/PixelIcon';
import { AuthShell, buttonClass, inputClass, labelClass } from '@/components/auth/AuthShell';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setSent(true);
      } else if (res.status === 429) {
        setError('Trop de demandes, réessayez dans quelques minutes.');
      } else {
        setError('Adresse email invalide.');
      }
    } catch {
      setError('Une erreur est survenue, réessayez.');
    }
    setIsLoading(false);
  };

  return (
    <AuthShell title="Mot de passe oublié" subtitle="Recevez un lien pour en choisir un nouveau">
      {sent ? (
        <div className="space-y-6">
          <div role="status" className="flex items-center gap-2 bg-success-surface border-[3px] border-success text-success px-4 py-3 text-sm">
            <PixelIcon name="CheckCircle2" className="w-4 h-4 flex-shrink-0" />
            Si un compte existe pour cette adresse, un email de réinitialisation vient d&apos;être envoyé (lien valable 1 heure).
          </div>
          <Link href="/auth/signin" className={buttonClass}>Retour à la connexion</Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {error && (
            <div role="alert" className="flex items-center gap-2 bg-error-surface border-[3px] border-error text-error px-4 py-3 text-sm">
              <PixelIcon name="AlertCircle" className="w-4 h-4 flex-shrink-0" />
              {error}
            </div>
          )}
          <div>
            <label htmlFor="email" className={labelClass}>
              <PixelIcon name="Mail" className="w-4 h-4" />
              Email
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              className={inputClass}
              placeholder="votre@email.com"
            />
          </div>
          <button type="submit" disabled={isLoading} className={buttonClass}>
            {isLoading ? 'Envoi...' : 'Envoyer le lien'}
          </button>
          <p className="text-center text-sm">
            <Link href="/auth/signin" className="text-accent hover:text-accent-border font-medium transition-colors">
              Retour à la connexion
            </Link>
          </p>
        </form>
      )}
    </AuthShell>
  );
}
