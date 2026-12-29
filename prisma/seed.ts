import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient, type Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import {
  resolveSeedOptions,
  resetContent,
  syncContent,
  type InterviewQuestion,
} from './seed-lib';

const prisma = new PrismaClient();

// Seed non destructif et idempotent : ne fait que créer/mettre à jour le
// contenu. Voir prisma/seed-lib.ts pour le détail et le README pour les
// variables SEED_RESET / SEED_ADMIN_PASSWORD.
async function main() {
  const options = resolveSeedOptions(process.env);
  options.warnings.forEach((w) => console.warn(`⚠️  ${w}`));

  console.log('🌱 Début du seeding...');

  const questionsPath = join(__dirname, 'data', 'interview-questions.json');
  const allQuestions: InterviewQuestion[] = JSON.parse(readFileSync(questionsPath, 'utf-8'));

  await prisma.$transaction(
    async (tx: Prisma.TransactionClient) => {
      if (options.reset) {
        await resetContent(tx);
        console.log('🧹 SEED_RESET=1 : contenu supprimé, progression des comptes réinitialisée');
      }
      const stats = await syncContent(tx, allQuestions);
      console.log(
        `📚 Contenu : ${stats.created} créé(s), ${stats.updated} mis à jour, ${stats.unchanged} inchangé(s)`,
      );
    },
    { timeout: 120_000, maxWait: 10_000 },
  );

  if (options.adminPassword) {
    // update: {} -> un compte existant n'est jamais modifié (mot de passe compris).
    const admin = await prisma.user.upsert({
      where: { email: 'admin@test.com' },
      update: {},
      create: {
        email: 'admin@test.com',
        password: await bcrypt.hash(options.adminPassword, 10),
        name: 'Admin',
        division: 'BRONZE',
        // Compte de test : déjà vérifié (aucun email envoyé en local).
        emailVerified: new Date(),
      },
    });
    console.log('👤 Compte admin de test présent:', admin.email);
  } else {
    console.log('👤 Aucun compte admin créé (SEED_ADMIN_PASSWORD absent ou production)');
  }

  console.log('✨ Seeding terminé avec succès!');
}

main()
  .catch((e) => {
    console.error('❌ Erreur lors du seeding:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
