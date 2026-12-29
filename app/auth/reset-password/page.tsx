'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { PixelIcon } from '@/components/PixelIcon';
import { AuthShell, buttonClass, inputClass, labelClass } from '@/components/auth/AuthShell';
import { passwordSchema } from '@/lib/quiz/validations';

function ResetContent() {
  const token = useSearchParams().get('token');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => `${i.message}.`).join(' '));
      return;
    }
    if (password !== confirm) {
      setError('Les mots de passe ne correspondent pas.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setDone(true);
      } else {
        setError(data.error || 'Impossible de modifier le mot de passe.');
      }
    } catch {
      setError('Une erreur est survenue, réessayez.');
    }
    setIsLoading(false);
  };

  if (!token) {
    return (
      <AuthShell title="Lien invalide">
        <div className="space-y-6">
          <div role="alert" className="flex items-center gap-2 bg-error-surface border-[3px] border-error text-error px-4 py-3 text-sm">
            <PixelIcon name="AlertCircle" className="w-4 h-4 flex-shrink-0" />
            Ce lien est invalide. Refaites une demande de réinitialisation.
          </div>
          <Link href="/auth/forgot-password" className={buttonClass}>Mot de passe oublié</Link>
        </div>
      </AuthShell>
    );
  }

  if (done) {
    return (
      <AuthShell title="Mot de passe changé">
        <div className="space-y-6">
          <div role="status" className="flex items-center gap-2 bg-success-surface border-[3px] border-success text-success px-4 py-3 text-sm">
            <PixelIcon name="CheckCircle2" className="w-4 h-4 flex-shrink-0" />
            Votre mot de passe a été modifié. Vous pouvez vous connecter.
          </div>
          <Link href="/auth/signin" className={buttonClass}>Se connecter</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Nouveau mot de passe" subtitle="Choisissez un mot de passe robuste">
      <form onSubmit={handleSubmit} className="space-y-6">
        {error && (
          <div role="alert" className="flex items-center gap-2 bg-error-surface border-[3px] border-error text-error px-4 py-3 text-sm">
            <PixelIcon name="AlertCircle" className="w-4 h-4 flex-shrink-0" />
            <span>
              {error}{' '}
              <Link href="/auth/forgot-password" className="underline">Refaire une demande</Link>
            </span>
          </div>
        )}
        <div>
          <label htmlFor="password" className={labelClass}>
            <PixelIcon name="Lock" className="w-4 h-4" />
            Nouveau mot de passe
          </label>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="new-password"
              className={`${inputClass} pr-12`}
              placeholder="••••••••"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-text-secondary hover:text-text-primary focus:outline-none focus:ring-[3px] focus:ring-focus-ring transition-colors"
              aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
            >
              <PixelIcon name={showPassword ? 'EyeOff' : 'Eye'} className="w-4 h-4" />
            </button>
          </div>
          <p className="mt-2 text-xs text-text-secondary">8 caractères minimum, avec une majuscule, une minuscule et un chiffre.</p>
        </div>
        <div>
          <label htmlFor="confirm" className={labelClass}>
            <PixelIcon name="Lock" className="w-4 h-4" />
            Confirmer le mot de passe
          </label>
          <input
            id="confirm"
            type={showPassword ? 'text' : 'password'}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            autoComplete="new-password"
            className={inputClass}
            placeholder="••••••••"
          />
        </div>
        <button type="submit" disabled={isLoading} className={buttonClass}>
          {isLoading ? 'Enregistrement...' : 'Modifier le mot de passe'}
        </button>
      </form>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetContent />
    </Suspense>
  );
}
