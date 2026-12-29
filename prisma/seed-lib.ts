import type { Prisma, Division } from '@prisma/client';

// Logique du seed, séparée de prisma/seed.ts pour pouvoir être testée sans
// base de données. Principe : le seed ne fait que CRÉER ou METTRE À JOUR le
// contenu (niveaux, quiz, questions, réponses). Il ne supprime ni ne
// réinitialise jamais de données utilisateur, sauf avec SEED_RESET=1
// (interdit en production).

export interface InterviewQuestion {
  id: string;
  category: string;
  question: string;
  recapText: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface CategoryPlan {
  category: string;
  name: string;
  description: string;
  order: number;
  minDivision: Division;
}

// Ordre de déblocage par division : fondamentaux d'abord, frameworks
// ensuite, sujets avancés/spécialisés en dernier.
export const CATEGORY_PLAN: CategoryPlan[] = [
  { category: 'HTML', name: 'HTML', description: "Structure, sémantique et accessibilité HTML pour vos entretiens techniques.", order: 1, minDivision: 'BRONZE' },
  { category: 'CSS/SCSS', name: 'CSS/SCSS', description: "Mise en page, sélecteurs et SCSS pour vos entretiens techniques.", order: 2, minDivision: 'BRONZE' },
  { category: 'JavaScript', name: 'JavaScript', description: "Fondamentaux et pièges classiques de JavaScript pour vos entretiens techniques.", order: 3, minDivision: 'SILVER' },
  { category: 'React', name: 'React', description: "Composants, hooks et rendu React pour vos entretiens techniques.", order: 4, minDivision: 'GOLD' },
  { category: 'Vue.js', name: 'Vue.js', description: "Réactivité et composants Vue pour vos entretiens techniques.", order: 5, minDivision: 'GOLD' },
  { category: 'Web Perf', name: 'Web Perf', description: "Core Web Vitals et optimisation de performance pour vos entretiens techniques.", order: 6, minDivision: 'PLATINE' },
  { category: 'IA', name: 'IA', description: "Outils IA pour développeurs (Copilot, chat, etc.) pour vos entretiens techniques.", order: 7, minDivision: 'DIAMOND' },
];

export const CHUNK_SIZE = 10;
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

export interface SeedOptions {
  /** Efface le contenu (et les tentatives qui en dépendent) avant de re-seeder. */
  reset: boolean;
  /** Mot de passe du compte admin de test ; null = pas de compte admin. */
  adminPassword: string | null;
  /** Avertissements à afficher (ex. mot de passe admin ignoré en production). */
  warnings: string[];
}

type Env = Record<string, string | undefined>;

export function resolveSeedOptions(env: Env): SeedOptions {
  const production = env.NODE_ENV === 'production';
  const warnings: string[] = [];

  const reset = env.SEED_RESET === '1';
  if (reset && production) {
    throw new Error(
      'SEED_RESET=1 est refusé en production (NODE_ENV=production) : il supprime le contenu et les tentatives des utilisateurs.',
    );
  }

  let adminPassword: string | null = null;
  const requested = env.SEED_ADMIN_PASSWORD;
  if (requested) {
    if (production) {
      warnings.push('SEED_ADMIN_PASSWORD ignoré : aucun compte admin n\'est créé en production.');
    } else if (requested.length < MIN_ADMIN_PASSWORD_LENGTH) {
      throw new Error(
        `SEED_ADMIN_PASSWORD doit contenir au moins ${MIN_ADMIN_PASSWORD_LENGTH} caractères.`,
      );
    } else {
      adminPassword = requested;
    }
  }

  return { reset, adminPassword, warnings };
}

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export interface SyncStats {
  created: number;
  updated: number;
  unchanged: number;
}

/**
 * Supprime le contenu de quiz. À n'appeler que derrière SEED_RESET=1.
 * UserAnswer.questionId n'est pas en cascade : on supprime explicitement
 * dans l'ordre. L'historique des comptes ne correspondant plus à aucun
 * quiz, leur progression est remise à zéro (les comptes sont conservés).
 */
export async function resetContent(tx: Prisma.TransactionClient): Promise<void> {
  await tx.userAnswer.deleteMany({});
  await tx.quizAttempt.deleteMany({});
  await tx.level.deleteMany({});
  await tx.user.updateMany({
    data: { division: 'BRONZE', divisionPoints: 0, totalScore: 0, quizzesCompleted: 0 },
  });
}

/**
 * Synchronise le contenu par upsert sur des clés naturelles (aucun id figé,
 * donc compatible avec une base déjà seedée par l'ancienne version) :
 *   Level    -> order (unique)
 *   Quiz     -> (levelId, title)
 *   Question -> (quizId, order)
 *   Answer   -> (questionId, order)
 * N'écrit que ce qui diffère : un second passage ne touche à rien (pas même
 * updatedAt). Ne supprime jamais rien : une question retirée du JSON reste en
 * base (les tentatives des utilisateurs la référencent).
 */
export async function syncContent(
  tx: Prisma.TransactionClient,
  allQuestions: InterviewQuestion[],
  log: (msg: string) => void = () => {},
): Promise<SyncStats> {
  const stats: SyncStats = { created: 0, updated: 0, unchanged: 0 };

  const byCategory = new Map<string, InterviewQuestion[]>();
  for (const q of allQuestions) {
    const list = byCategory.get(q.category) ?? [];
    list.push(q);
    byCategory.set(q.category, list);
  }

  for (const plan of CATEGORY_PLAN) {
    const levelData = {
      name: plan.name,
      description: plan.description,
      minDivision: plan.minDivision,
    };
    let level = await tx.level.findUnique({ where: { order: plan.order } });
    if (!level) {
      level = await tx.level.create({ data: { ...levelData, order: plan.order } });
      stats.created++;
    } else if (
      level.name !== levelData.name ||
      level.description !== levelData.description ||
      level.minDivision !== levelData.minDivision
    ) {
      level = await tx.level.update({ where: { id: level.id }, data: levelData });
      stats.updated++;
    } else {
      stats.unchanged++;
    }
    log(`Niveau ${level.name}`);

    const parts = chunk(byCategory.get(plan.category) ?? [], CHUNK_SIZE);
    for (let i = 0; i < parts.length; i++) {
      const title = `${plan.name} — Partie ${i + 1}`;
      const quizData = { description: plan.description, difficulty: 'MEDIUM' as const, passingScore: 70 };

      const existing = await tx.quiz.findFirst({
        where: { levelId: level.id, title },
        include: { questions: { include: { answers: true } } },
      });

      let quizId: string;
      if (!existing) {
        const created = await tx.quiz.create({ data: { ...quizData, title, levelId: level.id } });
        quizId = created.id;
        stats.created++;
      } else {
        quizId = existing.id;
        if (
          existing.description !== quizData.description ||
          existing.difficulty !== quizData.difficulty ||
          existing.passingScore !== quizData.passingScore
        ) {
          await tx.quiz.update({ where: { id: existing.id }, data: quizData });
          stats.updated++;
        } else {
          stats.unchanged++;
        }
      }

      for (let qi = 0; qi < parts[i].length; qi++) {
        const q = parts[i][qi];
        const order = qi + 1;
        const questionData = { question: q.question, explanation: q.explanation, points: 1 };
        const existingQ = existing?.questions.find((x) => x.order === order);

        let questionId: string;
        let existingAnswers = existingQ?.answers ?? [];
        if (!existingQ) {
          const created = await tx.question.create({ data: { ...questionData, order, quizId } });
          questionId = created.id;
          existingAnswers = [];
          stats.created++;
        } else {
          questionId = existingQ.id;
          if (
            existingQ.question !== questionData.question ||
            existingQ.explanation !== questionData.explanation ||
            existingQ.points !== questionData.points
          ) {
            await tx.question.update({ where: { id: existingQ.id }, data: questionData });
            stats.updated++;
          } else {
            stats.unchanged++;
          }
        }

        for (let ai = 0; ai < q.options.length; ai++) {
          const aOrder = ai + 1;
          const answerData = { text: q.options[ai], isCorrect: ai === q.correctIndex };
          const existingA = existingAnswers.find((x) => x.order === aOrder);
          if (!existingA) {
            await tx.answer.create({ data: { ...answerData, order: aOrder, questionId } });
            stats.created++;
          } else if (
            existingA.text !== answerData.text ||
            existingA.isCorrect !== answerData.isCorrect
          ) {
            await tx.answer.update({ where: { id: existingA.id }, data: answerData });
            stats.updated++;
          } else {
            stats.unchanged++;
          }
        }
      }
      log(`Quiz ${title} (${parts[i].length} questions)`);
    }
  }

  return stats;
}
