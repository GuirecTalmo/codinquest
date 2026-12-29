// Exécute une tâche sans bloquer la réponse HTTP (serveur Node persistant).
// Sert aux routes anti-énumération : le temps de réponse ne dépend pas de
// l'existence du compte ni de la latence de Brevo. Les erreurs sont
// journalisées sans donnée sensible (jamais d'email ni de lien).
const pending = new Set<Promise<void>>();

export function runInBackground(label: string, task: () => Promise<void>): void {
  const p = task()
    .catch((error) => {
      const name = error instanceof Error ? error.name : 'Error';
      // Message uniquement pour nos erreurs d'email (sans donnée sensible) ; les
      // autres (ex. Prisma) peuvent contenir des valeurs de requête.
      const message = name === 'EmailConfigError' || name === 'EmailSendError' ? (error as Error).message : '';
      console.error(`[${label}] échec en arrière-plan : ${name}${message ? ` — ${message}` : ''}`);
    })
    .finally(() => pending.delete(p));
  pending.add(p);
}

/** Pour les tests : attend la fin des tâches lancées. */
export async function settleBackground(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}
