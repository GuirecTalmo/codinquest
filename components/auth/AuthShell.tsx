import Image from 'next/image';

/** Cadre commun des pages d'authentification (même style que connexion / inscription). */
export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-bg p-4">
      <div className="w-full max-w-md">
        <div className="bg-surface border-[3px] border-border shadow-hard p-8">
          <div className="flex flex-col items-center text-center mb-8">
            <Image
              src="/icons/chest-closed-48.png"
              alt=""
              aria-hidden="true"
              width={48}
              height={48}
              unoptimized
              className="w-12 h-12 mb-3 [image-rendering:pixelated]"
            />
            <h1 className="text-3xl font-display font-bold text-text-primary mb-2">{title}</h1>
            {subtitle && <p className="text-text-secondary">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

export const buttonClass =
  'w-full flex items-center justify-center gap-2 bg-accent border-[3px] border-accent-border text-on-accent font-semibold py-3 px-4 shadow-hard hover:shadow-none hover:translate-x-[3px] hover:translate-y-[3px] transition-all focus:outline-none focus:ring-[3px] focus:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-hard disabled:translate-x-0 disabled:translate-y-0';

export const inputClass =
  'w-full px-4 py-3 bg-surface-dimmed border-[3px] border-border text-text-primary placeholder-text-secondary focus:outline-none focus:ring-[3px] focus:ring-focus-ring transition-all';

export const labelClass =
  'flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-text-secondary mb-2';
