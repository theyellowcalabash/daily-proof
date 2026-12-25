import type { CreateTypes } from 'canvas-confetti';

let fire: Promise<CreateTypes> | null = null;

function load(): Promise<CreateTypes> {
  fire ??= import('canvas-confetti').then(({ default: confetti }) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'confetti';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);
    // Drawing in a web worker would be blocked by the page's security policy.
    return confetti.create(canvas, { resize: true, useWorker: false });
  });
  return fire;
}

const COLORS = ['#3ddc7a', '#0b7d3b', '#a5f0c2', '#ffd447', '#ffffff'];

/** Throws confetti. A big one is for streak milestones. Does nothing for people who prefer reduced motion. */
export async function celebrate(big = false): Promise<void> {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const confetti = await load();
  const side = (x: number, angle: number, count: number) =>
    void confetti({ particleCount: count, angle, spread: 65, startVelocity: 58, ticks: 260, origin: { x, y: 0.85 }, colors: COLORS });
  side(0, 58, 90);
  side(1, 122, 90);
  if (!big) return;
  for (let i = 1; i <= 4; i++) {
    setTimeout(() => void confetti({ particleCount: 70, spread: 360, startVelocity: 32, ticks: 200, origin: { x: 0.15 + 0.7 * Math.random(), y: 0.15 + 0.25 * Math.random() }, colors: COLORS }), i * 380);
  }
}

export const isMilestone = (streak: number): boolean => streak > 0 && (streak % 7 === 0 || streak === 3);
