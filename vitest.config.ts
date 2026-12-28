import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Tests de logique métier uniquement : environnement node, alias "@/" aligné
// sur tsconfig.json, aucun accès base de données (Prisma est mocké).
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(__dirname) },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
