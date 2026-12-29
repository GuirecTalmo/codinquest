import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(__dirname, '../prisma/migrations');
const migration = readdirSync(dir).find((d) => d.endsWith('_email_verification_tokens'))!;
const sql = readFileSync(path.join(dir, migration, 'migration.sql'), 'utf8');
const schema = readFileSync(path.resolve(__dirname, '../prisma/schema.prisma'), 'utf8');

describe('migration email_verification_tokens', () => {
  it('marque vérifiés les utilisateurs déjà présents (backfill) après l\'ajout de la colonne', () => {
    const add = sql.indexOf('ADD COLUMN     "emailVerified"');
    const backfill = sql.indexOf('UPDATE "User" SET "emailVerified"');
    expect(add).toBeGreaterThan(-1);
    expect(backfill).toBeGreaterThan(add);
  });

  it('les jetons sont supprimés avec l\'utilisateur (ON DELETE CASCADE) et le hash est unique', () => {
    expect(sql).toMatch(/AuthToken_userId_fkey[^;]*ON DELETE CASCADE/);
    expect(sql).toContain('CREATE UNIQUE INDEX "AuthToken_tokenHash_key"');
    expect(schema).toMatch(/onDelete: Cascade/);
  });
});
