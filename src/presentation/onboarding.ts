/**
 * L4 — pure state machine and copy for the three first-minute prompts.
 */

export type Step = 'move' | 'pickup' | 'fit' | 'done';

export interface OnboardingFacts {
  readonly movedMetres: number;
  readonly holding: boolean;
  readonly fittedCount: number;
}

export interface OnboardingKeys {
  readonly move: string;
  readonly grab: string;
}

export function nextStep(step: Step, facts: OnboardingFacts): Step {
  if (facts.fittedCount > 0) return 'done';
  if (step === 'done') return 'done';
  if (step === 'move') return facts.movedMetres >= 2 ? 'pickup' : 'move';
  if (step === 'pickup') return facts.holding ? 'fit' : 'pickup';
  return 'fit';
}

export function promptFor(step: Step, keys: OnboardingKeys): string | null {
  switch (step) {
    case 'move':
      return `Move with ${keys.move} / Arrows · double-tap or Shift to run`;
    case 'pickup':
      return `Look at a loose part and press ${keys.grab} to grab`;
    case 'fit':
      return `Carry to a faint shape · ${keys.grab} fit · Q/F rotate · R drop`;
    case 'done':
      return null;
  }
}
