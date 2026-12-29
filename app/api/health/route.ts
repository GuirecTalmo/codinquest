import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

// Contrôle de santé pour la supervision : public, sans authentification, sans
// aucune donnée sensible. 200 si la base répond à une requête triviale dans le
// délai imparti, 503 sinon (jamais de détail d'erreur dans la réponse).
export const dynamic = 'force-dynamic';

const DB_TIMEOUT_MS = 3000;
const HEADERS = { 'Cache-Control': 'no-store' };

export async function GET() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), DB_TIMEOUT_MS);
      }),
    ]);
    return NextResponse.json({ status: 'ok' }, { status: 200, headers: HEADERS });
  } catch {
    return NextResponse.json({ status: 'unavailable' }, { status: 503, headers: HEADERS });
  } finally {
    clearTimeout(timer);
  }
}
