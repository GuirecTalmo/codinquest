'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { PixelIcon } from '@/components/PixelIcon';
import { AuthShell, buttonClass } from '@/components/auth/AuthShell';

type State = { kind: 'loading' } | { kind: 'ok' } | { kind: 'error'; message: string };

function VerifyContent() {
  const token = useSearchParams().get('token');
  const [state, setState] = useState<State>(
    token ? { kind: 'loading' } : { kind: 'error', message: 'Ce lien est invalide. Demandez un nouvel email depuis la page de connexion.' }
  );
  // Le jeton est à usage unique : une seule requête, même en mode strict de React.
  const started = useRef(false);

  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    fetch('/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        setState(res.ok ? { kind: 'ok' } : { kind: 'error', message: data.error || 'Impossible de confirmer votre email.' });
      })
      .catch(() => setState({ kind: 'error', message: 'Une erreur est survenue, réessayez.' }));
  }, [token]);

  return (
    <AuthShell title="Activation du compte">
      {state.kind === 'loading' && (
        <p role="status" className="text-center text-text-secondary">Vérification en cours...</p>
      )}
      {state.kind === 'ok' && (
        <div className="space-y-6">
          <div role="status" className="flex items-center gap-2 bg-success-surface border-[3px] border-success text-success px-4 py-3 text-sm">
            <PixelIcon name="CheckCircle2" className="w-4 h-4 flex-shrink-0" />
            Email confirmé ! Votre compte est actif.
          </div>
          <Link href="/auth/signin" className={buttonClass}>Se connecter</Link>
        </div>
      )}
      {state.kind === 'error' && (
        <div className="space-y-6">
          <div role="alert" className="flex items-center gap-2 bg-error-surface border-[3px] border-error text-error px-4 py-3 text-sm">
            <PixelIcon name="AlertCircle" className="w-4 h-4 flex-shrink-0" />
            {state.message}
          </div>
          <Link href="/auth/signin" className={buttonClass}>Retour à la connexion</Link>
        </div>
      )}
    </AuthShell>
  );
}

export default function VerifyPage() {
  return (
    <Suspense fallback={null}>
      <VerifyContent />
    </Suspense>
  );
}
