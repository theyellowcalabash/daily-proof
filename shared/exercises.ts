import list from './exercises.json' with { type: 'json' };
import type { ExerciseSummary } from './plan.ts';

export interface Exercise extends ExerciseSummary {
  how: string[];
}

export const exercises = list as Exercise[];
