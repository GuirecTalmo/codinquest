import { describe, it, expect } from 'vitest';
import type { Prisma } from '@prisma/client';
import { resolveSeedOptions, syncContent, CATEGORY_PLAN, type InterviewQuestion } from '@/prisma/seed-lib';

// --- Garde-fous d'environnement -------------------------------------------

describe('resolveSeedOptions', () => {
  it('refuse SEED_RESET=1 en production', () => {
    expect(() => resolveSeedOptions({ NODE_ENV: 'production', SEED_RESET: '1' })).toThrow(/production/);
  });

  it('autorise SEED_RESET=1 hors production, et ne reset pas par défaut', () => {
    expect(resolveSeedOptions({ NODE_ENV: 'development', SEED_RESET: '1' }).reset).toBe(true);
    expect(resolveSeedOptions({}).reset).toBe(false);
  });

  it('ne crée pas d\'admin sans SEED_ADMIN_PASSWORD', () => {
    expect(resolveSeedOptions({ NODE_ENV: 'development' }).adminPassword).toBeNull();
  });

  it('ne crée jamais d\'admin en production, même avec un mot de passe', () => {
    const o = resolveSeedOptions({ NODE_ENV: 'production', SEED_ADMIN_PASSWORD: 'unMotDePasseLong1' });
    expect(o.adminPassword).toBeNull();
    expect(o.warnings.length).toBe(1);
  });

  it('lit le mot de passe admin depuis l\'environnement hors production', () => {
    expect(resolveSeedOptions({ NODE_ENV: 'development', SEED_ADMIN_PASSWORD: 'unMotDePasseLong1' }).adminPassword)
      .toBe('unMotDePasseLong1');
  });

  it('refuse un mot de passe admin trop court', () => {
    expect(() => resolveSeedOptions({ SEED_ADMIN_PASSWORD: 'court' })).toThrow(/8 caractères/);
  });
});

// --- Contenu : idempotent et non destructif --------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

// Faux client Prisma en mémoire, limité à ce que syncContent utilise.
// Toute méthode de suppression fait échouer le test.
function createFakeTx() {
  const tables: Record<string, Row[]> = { level: [], quiz: [], question: [], answer: [] };
  const writes = { create: 0, update: 0 };
  let seq = 0;

  const model = (name: string, children?: Record<string, string>) => ({
    findUnique: async ({ where }: { where: Row }) =>
      tables[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
    findFirst: async ({ where, include }: { where: Row; include?: Row }) => {
      const row = tables[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
      if (!row) return null;
      if (!include) return row;
      return {
        ...row,
        questions: tables.question
          .filter((q) => q.quizId === row.id)
          .map((q) => ({ ...q, answers: tables.answer.filter((a) => a.questionId === q.id) })),
      };
    },
    create: async ({ data }: { data: Row }) => {
      writes.create++;
      const row = { id: `${name}${++seq}`, ...data };
      tables[name].push(row);
      return row;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      writes.update++;
      const row = tables[name].find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
    deleteMany: async () => {
      throw new Error(`deleteMany interdit sur ${name}`);
    },
    delete: async () => {
      throw new Error(`delete interdit sur ${name}`);
    },
    ...(children ?? {}),
  });

  const tx = {
    level: model('level'),
    quiz: model('quiz'),
    question: model('question'),
    answer: model('answer'),
  } as unknown as Prisma.TransactionClient;

  return { tx, tables, writes };
}

function makeQuestions(): InterviewQuestion[] {
  return CATEGORY_PLAN.flatMap((plan) =>
    Array.from({ length: 12 }, (_, i) => ({
      id: `${plan.category}-${i}`,
      category: plan.category,
      question: `Question ${plan.category} ${i}`,
      recapText: 'r',
      options: ['a', 'b', 'c', 'd'],
      correctIndex: i % 4,
      explanation: `Explication ${i}`,
    })),
  );
}

describe('syncContent', () => {
  it('crée niveaux, quiz (par 10), questions et réponses', async () => {
    const { tx, tables } = createFakeTx();
    await syncContent(tx, makeQuestions());
    expect(tables.level).toHaveLength(7);
    expect(tables.quiz).toHaveLength(14); // 12 questions -> 2 parties par catégorie
    expect(tables.question).toHaveLength(84);
    expect(tables.answer).toHaveLength(336);
    expect(tables.answer.filter((a) => a.isCorrect)).toHaveLength(84);
  });

  it('second passage : aucune écriture, aucun doublon', async () => {
    const { tx, tables, writes } = createFakeTx();
    await syncContent(tx, makeQuestions());
    const before = JSON.stringify(tables);
    writes.create = 0;
    writes.update = 0;
    const stats = await syncContent(tx, makeQuestions());
    expect(writes).toEqual({ create: 0, update: 0 });
    expect(stats.created + stats.updated).toBe(0);
    expect(JSON.stringify(tables)).toBe(before);
  });

  it('met à jour en place (mêmes ids) un contenu modifié, sans rien supprimer', async () => {
    const { tx, tables } = createFakeTx();
    await syncContent(tx, makeQuestions());
    const ids = tables.question.map((q) => q.id);

    const changed = makeQuestions();
    changed[0].question = 'Question corrigée';
    changed[0].correctIndex = 3;
    const stats = await syncContent(tx, changed);

    expect(stats.updated).toBeGreaterThan(0);
    expect(tables.question.map((q) => q.id)).toEqual(ids);
    expect(tables.question).toHaveLength(84);
    expect(tables.question.some((q) => q.question === 'Question corrigée')).toBe(true);
    expect(tables.answer).toHaveLength(336);
  });

  it('adopte un contenu déjà présent (ids existants) au lieu de le dupliquer', async () => {
    const { tx, tables } = createFakeTx();
    await syncContent(tx, makeQuestions());
    // Simule une base seedée par l'ancienne version : ids différents, même contenu.
    for (const t of Object.values(tables)) t.forEach((r) => { r.id = `legacy-${r.id}`; });
    tables.quiz.forEach((r) => { r.levelId = `legacy-${r.levelId}`; });
    tables.question.forEach((r) => { r.quizId = `legacy-${r.quizId}`; });
    tables.answer.forEach((r) => { r.questionId = `legacy-${r.questionId}`; });
    await syncContent(tx, makeQuestions());
    expect(tables.level).toHaveLength(7);
    expect(tables.quiz).toHaveLength(14);
    expect(tables.question).toHaveLength(84);
    expect(tables.answer).toHaveLength(336);
  });
});
