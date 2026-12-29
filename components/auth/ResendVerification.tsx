'use client';

import { useState } from 'react';
import { PixelIcon } from '@/components/PixelIcon';

/** Bouton « Renvoyer l'email » : réponse générique, limitée côté serveur (IP + email). */
export function ResendVerification({ email }: { email: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'limited' | 'error'>('idle');

  const resend = async () => {
    setState('loading');
    try {
      const res = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      setState(res.ok ? 'done' : res.status === 429 ? 'limited' : 'error');
    } catch {
      setState('error');
    }
  };

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={resend}
        disabled={state === 'loading' || state === 'done'}
        className="w-full flex items-center justify-center gap-2 bg-surface-dimmed border-[3px] border-border text-text-primary font-semibold py-2 px-4 shadow-hard hover:shadow-none hover:translate-x-[3px] hover:translate-y-[3px] transition-all focus:outline-none focus:ring-[3px] focus:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-hard disabled:translate-x-0 disabled:translate-y-0"
      >
        <PixelIcon name="Mail" className="w-4 h-4" />
        {state === 'loading' ? 'Envoi...' : 'Renvoyer l\'email'}
      </button>
      {state === 'done' && (
        <p role="status" className="text-sm text-success">
          Si un compte non vérifié existe pour cette adresse, un nouvel email vient d&apos;être envoyé.
        </p>
      )}
      {state === 'limited' && (
        <p role="alert" className="text-sm text-error">Trop de demandes, réessayez dans quelques minutes.</p>
      )}
      {state === 'error' && (
        <p role="alert" className="text-sm text-error">Une erreur est survenue, réessayez.</p>
      )}
    </div>
  );
}
