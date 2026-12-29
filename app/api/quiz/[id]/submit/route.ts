import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { quizSubmissionSchema } from '@/lib/quiz/validations';
import { calculateScore, checkIfPassed } from '@/lib/quiz/score';
import { DIVISIONS_ORDER, isDivisionAtLeast } from '@/lib/quiz/divisions';
import { rateLimit } from '@/lib/rate-limit';
import { isEmailVerified } from '@/lib/verified';
import { Division } from '@prisma/client';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Vérifier que l'utilisateur est authentifié
    const session = await auth();

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: 'Non authentifié' },
        { status: 401 }
      );
    }

    const userId = session.user.id as string;
    const { id: quizId } = await params;

    // Limiter le nombre de soumissions par utilisateur pour empêcher le spam
    const { success, retryAfterSeconds } = rateLimit(`submit:${userId}`, 20, 60 * 1000);
    if (!success) {
      return NextResponse.json(
        { error: 'Trop de tentatives, réessayez plus tard' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
      );
    }

    // Défense en profondeur : un compte non vérifié ne joue pas, même avec une
    // session valide (ex. session ouverte avant le retrait de la vérification).
    if (!(await isEmailVerified(userId))) {
      return NextResponse.json(
        { error: 'Email non vérifié : confirmez votre adresse pour jouer' },
        { status: 403 }
      );
    }

    // Récupérer le body de la requête
    // JSON invalide ou corps vide : erreur client (400), pas une panne serveur
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: 'Corps de requête JSON invalide' },
        { status: 400 }
      );
    }

    // Valider les données avec Zod
    const validationResult = quizSubmissionSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          error: 'Données invalides',
          details: validationResult.error.issues,
        },
        { status: 400 }
      );
    }

    const { answers, timeSpent } = validationResult.data;

    // Récupérer le quiz avec ses questions et réponses correctes
    const quiz = await prisma.quiz.findUnique({
      where: { id: quizId },
      include: {
        level: {
          select: { minDivision: true },
        },
        questions: {
          include: {
            // Toutes les réponses : sert à vérifier l'appartenance des ids
            // envoyés, la bonne réponse est filtrée via isCorrect.
            answers: {
              select: { id: true, isCorrect: true },
            },
          },
        },
      },
    });

    if (!quiz) {
      return NextResponse.json(
        { error: 'Quiz non trouvé' },
        { status: 404 }
      );
    }

    // Chaque questionId/answerId envoyé doit appartenir à CE quiz, la réponse
    // doit appartenir à la question, et une question ne peut être envoyée
    // qu'une fois. Sinon 400 sans rien enregistrer (évite aussi une 500 sur
    // la clé étrangère / la contrainte unique [attemptId, questionId]).
    const answersByQuestion = new Map(
      quiz.questions.map((q) => [q.id, new Set(q.answers.map((a) => a.id))])
    );
    const seenQuestions = new Set<string>();
    for (const a of answers) {
      const validAnswerIds = answersByQuestion.get(a.questionId);
      if (
        !validAnswerIds ||
        !validAnswerIds.has(a.answerId) ||
        seenQuestions.has(a.questionId)
      ) {
        return NextResponse.json(
          { error: 'Réponses invalides pour ce quiz' },
          { status: 400 }
        );
      }
      seenQuestions.add(a.questionId);
    }

    // Vérifier que la division de l'utilisateur permet d'accéder à ce niveau
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { division: true, divisionPoints: true },
    });

    if (!user || !isDivisionAtLeast(user.division, quiz.level.minDivision)) {
      return NextResponse.json(
        { error: 'Division insuffisante pour accéder à ce quiz' },
        { status: 403 }
      );
    }

    // Préparer les données pour le calcul du score
    const questionsWithCorrectAnswers = quiz.questions.map((q) => ({
      id: q.id,
      points: q.points,
      correctAnswerId: q.answers.find((a) => a.isCorrect)?.id || '', // Première réponse correcte (normalement il n'y en a qu'une)
    }));

    // Calculer le score
    const score = calculateScore(answers, questionsWithCorrectAnswers);
    const isPassed = checkIfPassed(score, quiz.passingScore);

    // Calculer les points totaux
    const totalPoints = quiz.questions.reduce((sum, q) => sum + q.points, 0);
    const pointsEarned = quiz.questions.reduce((sum, q) => {
      const userAnswer = answers.find((a) => a.questionId === q.id);
      const isCorrect = q.answers.some((a) => a.isCorrect && a.id === userAnswer?.answerId);
      return sum + (isCorrect ? q.points : 0);
    }, 0);

    // Créer la tentative de quiz et les réponses utilisateur dans une transaction
    const result = await prisma.$transaction(async (tx) => {
      // Verrou de ligne sur l'utilisateur : sérialise ses soumissions
      // simultanées. Sans lui, deux envois concurrents (READ COMMITTED) ne
      // voient pas la tentative non validée de l'autre, et comptent tous deux
      // comme « première réussite » (score/série/promotion doublés). Le second
      // attend la fin du premier puis voit sa tentative réussie.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;

      // Créer la tentative
      const attempt = await tx.quizAttempt.create({
        data: {
          userId,
          quizId,
          score,
          pointsEarned,
          totalPoints,
          isPassed,
          timeSpent: timeSpent || null,
        },
      });

      // Créer les réponses utilisateur
      await tx.userAnswer.createMany({
        data: answers.map((answer) => ({
          attemptId: attempt.id,
          questionId: answer.questionId,
          answerId: answer.answerId,
        })),
      });

      // Les stats agrégées (score total, division, quiz complétés) ne sont
      // affectées que par le premier verdict (réussite OU échec) sur ce quiz
      // par cet utilisateur — rejouer un quiz déjà maîtrisé (réussi une fois)
      // ne doit plus rien changer, sous peine de pouvoir farmer le classement
      // et les divisions, ou de casser une série de promotion en s'entraînant
      // sur du contenu déjà acquis.
      const priorPass = await tx.quizAttempt.findFirst({
        where: { userId, quizId, isPassed: true, id: { not: attempt.id } },
        select: { id: true },
      });
      const wasAlreadyMastered = !!priorPass;

      let newDivision: string | null = null;
      // Valeurs finales après cette tentative, pour que l'écran de résultat
      // puisse montrer l'état réel de la série même quand elle n'a pas
      // bougé (quiz déjà maîtrisé) -- voir le composant ProgressBar, déjà
      // utilisé sur le dashboard avec les mêmes `current`/`division`.
      let finalDivision: string = user.division;
      let finalDivisionPoints: number = user.divisionPoints;

      if (isPassed && !wasAlreadyMastered) {
        const updatedUser = await tx.user.update({
          where: { id: userId },
          data: {
            quizzesCompleted: { increment: 1 },
            totalScore: { increment: pointsEarned },
            divisionPoints: { increment: 1 },
          },
          select: {
            division: true,
            divisionPoints: true,
          },
        });

        finalDivision = updatedUser.division;
        finalDivisionPoints = updatedUser.divisionPoints;

        // Vérifier si promotion nécessaire (après incrément, divisionPoints peut être >= 3)
        if (updatedUser.divisionPoints >= 3) {
          const currentDivision = updatedUser.division;
          const currentIndex = DIVISIONS_ORDER.indexOf(currentDivision as Division);
          if (currentIndex < DIVISIONS_ORDER.length - 1) {
            const nextDivision = DIVISIONS_ORDER[currentIndex + 1] as Division;
            await tx.user.update({
              where: { id: userId },
              data: {
                division: nextDivision,
                divisionPoints: 0,
              },
            });
            newDivision = nextDivision;
            finalDivision = nextDivision;
            finalDivisionPoints = 0;
          }
        }
      } else if (!isPassed && !wasAlreadyMastered) {
        // Échec sur un quiz jamais réussi : la série de réussites consécutives repart à zéro
        await tx.user.update({
          where: { id: userId },
          data: { divisionPoints: 0 },
        });
        finalDivisionPoints = 0;
      }

      return { attempt, newDivision, finalDivision, finalDivisionPoints, wasAlreadyMastered };
    });

    // Préparer les réponses correctes pour le retour -- l'explication n'est
    // envoyée qu'ici, jamais avant soumission (voir getQuizForUser).
    const correctAnswers = quiz.questions.map((q) => ({
      questionId: q.id,
      correctAnswerId: q.answers.find((a) => a.isCorrect)?.id || null,
      explanation: q.explanation,
    }));

    return NextResponse.json({
      success: true,
      score,
      isPassed,
      pointsEarned,
      totalPoints,
      division: result.newDivision || undefined,
      currentDivision: result.finalDivision,
      divisionPoints: result.finalDivisionPoints,
      wasAlreadyMastered: result.wasAlreadyMastered,
      correctAnswers,
    });
  } catch (error) {
    console.error('Erreur lors de la soumission du quiz:', error);
    return NextResponse.json(
      { error: 'Une erreur est survenue lors de la soumission du quiz' },
      { status: 500 }
    );
  }
}

