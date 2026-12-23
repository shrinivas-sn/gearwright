/**
 * L2 — pure key-rebinding rules. Two exclusive context groups may not clash inside
 * themselves; unrelated shared keys across groups (such as reload and secondary both R)
 * stay untouched.
 */

import type { InputBindings } from './input-system.ts';

export type RebindableAction =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'run'
  | 'primary'
  | 'secondary'
  | 'rotateLeft'
  | 'rotateRight'
  | 'hint'
  | 'jump'
  | 'crouch'
  | 'reload'
  | 'weaponNext'
  | 'fireMode';

export const REBINDABLE_ACTIONS: ReadonlyArray<RebindableAction> = [
  'forward',
  'back',
  'left',
  'right',
  'run',
  'primary',
  'secondary',
  'rotateLeft',
  'rotateRight',
  'hint',
  'jump',
  'crouch',
  'reload',
  'weaponNext',
  'fireMode'
];

const EXPLORING_GROUP: ReadonlyArray<RebindableAction> = [
  'forward',
  'back',
  'left',
  'right',
  'run',
  'jump',
  'crouch',
  'primary',
  'reload',
  'weaponNext',
  'fireMode',
  'hint'
];

const CARRYING_GROUP: ReadonlyArray<RebindableAction> = [
  'forward',
  'back',
  'left',
  'right',
  'run',
  'primary',
  'secondary',
  'rotateLeft',
  'rotateRight'
];

const GROUPS: ReadonlyArray<ReadonlyArray<RebindableAction>> = [EXPLORING_GROUP, CARRYING_GROUP];

export const FORBIDDEN_BIND_KEYS: ReadonlySet<string> = new Set([
  'Escape',
  'KeyP',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5'
]);

export function isForbiddenBindKey(code: string): boolean {
  return FORBIDDEN_BIND_KEYS.has(code);
}

/**
 * Assign `code` to `action`. Any other action sharing a group with `action` that already
 * holds `code` swaps to `action`'s previous key. Forbidden codes are ignored.
 */
export function rebind(
  bindings: InputBindings,
  action: RebindableAction,
  code: string
): InputBindings {
  if (!code || isForbiddenBindKey(code)) return bindings;
  const oldCode = bindings[action];
  if (oldCode === code) return bindings;

  const shared = new Set<RebindableAction>();
  for (const group of GROUPS) {
    if (!group.includes(action)) continue;
    for (const member of group) {
      if (member !== action) shared.add(member);
    }
  }

  const next: Record<string, unknown> = { ...bindings, [action]: code };
  for (const other of shared) {
    if (bindings[other] === code) {
      next[other] = oldCode;
    }
  }
  return next as unknown as InputBindings;
}

/** Return only the rebindable keys that differ from `defaults`. */
export function diffBindings(
  bindings: InputBindings,
  defaults: InputBindings
): Partial<Record<RebindableAction, string>> {
  const out: Partial<Record<RebindableAction, string>> = {};
  for (const action of REBINDABLE_ACTIONS) {
    if (bindings[action] !== defaults[action]) {
      out[action] = bindings[action];
    }
  }
  return out;
}
