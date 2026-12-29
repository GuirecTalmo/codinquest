'use client';

import { useEffect, useRef, useState } from 'react';
import { signOut, useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { PixelIcon } from '@/components/PixelIcon';

export default function AccountPage() {
  const { data: session } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const closeDialog = () => {
    if (isLoading) return;
    setOpen(false);
    setPassword('');
    setError('');
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    passwordRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        setOpen(false);
        setPassword('');
        setError('');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, isLoading]);

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    try {
      const res = await fetch('/api/user/account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error || 'Une erreur est survenue, réessayez.');
        setIsLoading(false);
        return;
      }
      // Compte supprimé : on termine la session locale puis retour à l'accueil.
      await signOut({ redirect: false });
      router.push('/');
      router.refresh();
    } catch {
      setError('Impossible de joindre le serveur, réessayez.');
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-8">
      <h1 className="text-3xl font-display font-bold text-text-primary">Mon compte</h1>

      <section className="bg-surface border-[3px] border-border shadow-hard p-6">
        <h2 className="text-xl font-display font-bold text-text-primary mb-3">Informations</h2>
        <dl className="space-y-2 text-sm">
          <div className="flex gap-2">
            <dt className="uppercase tracking-wide text-text-secondary">Nom</dt>
            <dd className="text-text-primary">{session?.user?.name || '—'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="uppercase tracking-wide text-text-secondary">Email</dt>
            <dd className="text-text-primary">{session?.user?.email || '—'}</dd>
          </div>
        </dl>
      </section>

      <section className="bg-surface border-[3px] border-error shadow-hard p-6">
        <h2 className="text-xl font-display font-bold text-error mb-3">Supprimer mon compte</h2>
        <p className="text-text-secondary leading-relaxed mb-4">
          Cette action supprime définitivement votre compte et toutes vos données :
          tentatives, historique, score et division. Vous disparaîtrez du classement.
          Elle est irréversible.
        </p>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(true)}
          className="flex items-center gap-2 px-4 py-2 bg-error border-[3px] border-error text-on-state text-sm font-medium uppercase tracking-wide shadow-hard hover:shadow-none hover:translate-x-[3px] hover:translate-y-[3px] transition-all focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring"
        >
          <PixelIcon name="AlertCircle" className="w-4 h-4" />
          Supprimer mon compte
        </button>
      </section>

      {open && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeDialog();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
            aria-describedby="delete-desc"
            className="w-full max-w-md bg-surface border-[3px] border-error shadow-hard p-6"
          >
            <h2 id="delete-title" className="text-xl font-display font-bold text-error mb-3">
              Supprimer définitivement ?
            </h2>
            <p id="delete-desc" className="text-text-secondary leading-relaxed mb-5">
              Votre compte et toute votre progression seront effacés, sans retour possible.
              Pour confirmer, saisissez votre mot de passe.
            </p>

            <form onSubmit={handleDelete} className="space-y-5">
              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-2 bg-error-surface border-[3px] border-error text-error px-4 py-3 text-sm"
                >
                  <PixelIcon name="AlertCircle" className="w-4 h-4 flex-shrink-0" />
                  {error}
                </div>
              )}

              <div>
                <label
                  htmlFor="delete-password"
                  className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-text-secondary mb-2"
                >
                  <PixelIcon name="Lock" className="w-4 h-4" />
                  Mot de passe
                </label>
                <input
                  id="delete-password"
                  ref={passwordRef}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  disabled={isLoading}
                  className="w-full px-4 py-3 bg-surface-dimmed border-[3px] border-border text-text-primary focus:outline-none focus:ring-[3px] focus:ring-focus-ring transition-all disabled:opacity-50"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
                <button
                  type="button"
                  onClick={closeDialog}
                  disabled={isLoading}
                  className="px-4 py-3 bg-surface-dimmed border-[3px] border-border text-text-primary text-sm font-medium uppercase tracking-wide focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring disabled:opacity-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isLoading || password.length === 0}
                  className="flex items-center justify-center gap-2 px-4 py-3 bg-error border-[3px] border-error text-on-state text-sm font-medium uppercase tracking-wide shadow-hard hover:shadow-none hover:translate-x-[3px] hover:translate-y-[3px] transition-all focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-hard disabled:translate-x-0 disabled:translate-y-0"
                >
                  {isLoading ? 'Suppression...' : 'Supprimer définitivement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
