import { describe, expect, it } from 'vitest';
import { calculateScore, checkIfPassed } from '@/lib/quiz/score';
import { DIVISIONS_ORDER, getNextDivision, isDivisionAtLeast } from '@/lib/quiz/divisions';

const questions = [
  { id: 'q1', points: 10, correctAnswerId: 'a' },
  { id: 'q2', points: 10, correctAnswerId: 'b' },
];

describe('score', () => {
  it('calcule le pourcentage côté serveur à partir des bonnes réponses', () => {
    expect(calculateScore([{ questionId: 'q1', answerId: 'a' }, { questionId: 'q2', answerId: 'x' }], questions)).toBe(50);
  });
  it('une question non répondue vaut 0', () => {
    expect(calculateScore([], questions)).toBe(0);
  });
  it('seuil de réussite inclusif', () => {
    expect(checkIfPassed(70, 70)).toBe(true);
    expect(checkIfPassed(69, 70)).toBe(false);
  });
});

describe('divisions', () => {
  it('7 divisions dans l\'ordre, sans suivante après CHALLENGER', () => {
    expect(DIVISIONS_ORDER).toHaveLength(7);
    expect(getNextDivision('BRONZE')).toBe('SILVER');
    expect(getNextDivision('CHALLENGER')).toBeNull();
  });
  it('contrôle d\'accès par division', () => {
    expect(isDivisionAtLeast('GOLD', 'SILVER')).toBe(true);
    expect(isDivisionAtLeast('SILVER', 'GOLD')).toBe(false);
  });
});
