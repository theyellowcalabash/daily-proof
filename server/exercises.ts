import { readFileSync } from 'node:fs';
import type { ExerciseSummary } from '../shared/plan.ts';

export interface Exercise extends ExerciseSummary {
  how: string[];
}

const all = JSON.parse(readFileSync(new URL('./data/exercises.json', import.meta.url), 'utf8')) as Exercise[];

export const exercises = new Map(all.map((x) => [x.id, x]));
export const exerciseList: ExerciseSummary[] = all.map(({ how: _, ...rest }) => rest);
export const hasExercise = (id: string): boolean => exercises.has(id);
