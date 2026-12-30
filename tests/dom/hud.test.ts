import { describe, expect, it, vi } from 'vitest';

import {
  HUD_TOAST_LIFETIME_SECONDS,
  Hud,
  type HudSnapshot,
  type HudWeaponView
} from '../../src/presentation/hud.ts';

/** A fully-populated snapshot; individual tests override the fields they exercise. */
function makeSnapshot(overrides: Partial<HudSnapshot> = {}): HudSnapshot {
  return {
    focus: {
      targetName: 'Primary Coil',
      verb: 'Grab',
      keyLabel: 'F',
      valid: true
    },
    manipulation: {
      heldName: 'Coil (copper)',
      rotateKey: 'Q',
      confirmKey: 'E',
      cancelKey: 'Esc',
      socketState: 'preview'
    },
    objective: {
      puzzleTitle: 'P1 — Power the gate',
      state: 'InProgress',
      failedText: 'The gate has no power source.',
      meter: null
    },
    resources: {
      partsHeld: 2,
      partsRequired: 4,
      materials: [{ kind: 'copper', count: 3 }],
      blueprints: [],
      upgrades: []
    },
    log: {
      entries: [
        {
          id: 'clue/regulator-plate',
          title: 'Regulator Plate',
          text: 'PRESSURE FIRST.'
        }
      ]
    },
    hint: {
      level: 0,
      levelName: 'Environmental cue',
      text: null,
      keyLabel: 'H',
      scannerState: 'locked',
      scannerText: null
    },
    saveNote: null,
    entry: null,
    // No weapon system composed by default, so every other test exercises the pre-pass HUD.
    weapon: null,
    ...overrides
  };
}

function mountHud(): { root: HTMLDivElement; hud: Hud } {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const hud = new Hud(root);
  return { root, hud };
}

describe('Hud — §33.1 read-model render', () => {
  it('renders every surface of a snapshot into the static skeleton', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot());

    expect(root.querySelector('.gw-hud-focus-name')?.textContent).toBe('Primary Coil');
    expect(root.querySelector('.gw-hud-focus-verb')?.textContent).toBe('Grab');
    expect(root.querySelector('.gw-hud-focus-key')?.textContent).toBe('F');
    expect(root.querySelector('.gw-hud-focus-validity')?.textContent).toBe('✓ compatible');

    expect(root.querySelector('.gw-hud-held')?.textContent).toBe('Coil (copper)');
    expect(root.querySelector('.gw-hud-socket-icon')?.textContent).toBe('◇');
    expect(root.querySelector('.gw-hud-socket-text')?.textContent).toContain('compatible');
    // Carrying: the strip's keys and socket verdict are live, so they are shown.
    expect(root.querySelector('.gw-hud-bindings')?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(root.querySelector('.gw-hud-socket')?.classList.contains('gw-hud-hidden')).toBe(false);

    expect(root.querySelector('.gw-hud-objective-title')?.textContent).toBe('P1 — Power the gate');
    expect(root.querySelector('.gw-hud-objective-state')?.textContent).toBe('InProgress');
    expect(root.querySelector('.gw-hud-objective-failure-text')?.textContent).toBe(
      'The gate has no power source.'
    );
    // No machine behind the default snapshot (meter null): the gauge row is hidden.
    expect(root.querySelector('.gw-hud-objective-meter')?.classList.contains('gw-hud-hidden')).toBe(
      true
    );

    expect(root.querySelector('.gw-hud-parts')?.textContent).toBe('Parts 2 / 4');
    expect(root.querySelector('.gw-hud-material')?.textContent).toContain('copper');

    expect(root.querySelector('.gw-hud-log-heading')?.textContent).toBe('Field log — 1 entry');
    expect(root.querySelector('.gw-hud-log-title')?.textContent).toBe('Regulator Plate');
    expect(root.querySelector('.gw-hud-log-text')?.textContent).toBe('PRESSURE FIRST.');
    expect(root.querySelector('.gw-hud-log')?.classList.contains('gw-hud-hidden')).toBe(false);

    expect(root.querySelector('.gw-hud-hint-level')?.textContent).toBe('L0 · Environmental cue');
    expect(root.querySelector('.gw-hud-hint-key')?.textContent).toBe('H');

    root.remove();
  });

  it('reads a machine\'s live output against its declared ceiling, before and after it trips', () => {
    const { root, hud } = mountHud();
    const meterRow = root.querySelector('.gw-hud-objective-meter');

    // Branch C's entry beat: one open feed is under the ceiling.
    hud.render(
      makeSnapshot({
        objective: {
          puzzleTitle: 'C1 — Tuyere',
          state: 'InProgress',
          failedText: null,
          meter: { label: 'Pressure', value: 1, ceiling: 1.5, over: false }
        }
      })
    );
    expect(meterRow?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(meterRow?.textContent).toBe('Pressure 1 / 1.5');
    expect(meterRow?.classList.contains('gw-hud-objective-meter--over')).toBe(false);

    // Two feeds read 2 and trip the declared 1.5. The over state is words, not colour.
    hud.render(
      makeSnapshot({
        objective: {
          puzzleTitle: 'C1 — Tuyere',
          state: 'InProgress',
          failedText: 'One feed is enough — two would over-pressurise the tuyere.',
          meter: { label: 'Pressure', value: 2, ceiling: 1.5, over: true }
        }
      })
    );
    expect(meterRow?.textContent).toBe('Pressure 2 / 1.5 — over ceiling');
    expect(meterRow?.classList.contains('gw-hud-objective-meter--over')).toBe(true);

    // A machine that declares no ceiling omits the fraction rather than inventing one.
    hud.render(
      makeSnapshot({
        objective: {
          puzzleTitle: 'C1 — Tuyere',
          state: 'InProgress',
          failedText: null,
          meter: { label: 'Rotation', value: 1, ceiling: null, over: false }
        }
      })
    );
    expect(meterRow?.textContent).toBe('Rotation 1');
    expect(meterRow?.classList.contains('gw-hud-objective-meter--over')).toBe(false);

    hud.render(makeSnapshot());
    expect(meterRow?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });

  it('hides conditional lines when their value is null (never reads as a false negative)', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        focus: { targetName: null, verb: null, keyLabel: null, valid: null },
        objective: { puzzleTitle: null, state: null, failedText: null, meter: null },
        manipulation: {
          heldName: null,
          rotateKey: 'Q',
          confirmKey: 'E',
          cancelKey: 'Esc',
          socketState: 'none'
        },
        log: { entries: [] }
      })
    );

    // An empty log hides: "you have found nothing" is not "the world holds nothing".
    expect(root.querySelector('.gw-hud-log')?.classList.contains('gw-hud-hidden')).toBe(true);

    // Both the focus parent surface and its inner line hide directly (no CSS :has(:empty)).
    expect(root.querySelector('.gw-hud-focus')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-focus-line')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-objective-failure')?.classList.contains('gw-hud-hidden')).toBe(
      true
    );
    expect(root.querySelector('.gw-hud-objective-title')?.textContent).toBe('No active puzzle');
    // Empty-handed with no socket hides the strip (PLAN-readability 1.4), while
    // keeping the 'Empty-handed' text inside the element.
    expect(root.querySelector('.gw-hud-manipulation')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-held')?.textContent).toBe('Empty-handed');
    // ...but rotate/confirm/cancel and the socket verdict are not a state, they are an
    // action's vocabulary: while nothing is held they describe keys the player is not
    // using (E is the *focus* line's grab) and a socket that cannot apply.
    expect(root.querySelector('.gw-hud-bindings')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-socket')?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });

  it('shows the manipulation keys only while carrying, and restores them on the next grab', () => {
    const { root, hud } = mountHud();
    const empty = {
      heldName: null,
      rotateKey: 'Q',
      confirmKey: 'E',
      cancelKey: 'Esc',
      socketState: 'none' as const
    };

    hud.render(makeSnapshot({ manipulation: empty }));
    expect(root.querySelector('.gw-hud-held')?.textContent).toBe('Empty-handed');
    expect(root.querySelector('.gw-hud-bindings')?.classList.contains('gw-hud-hidden')).toBe(true);

    // Carrying with nothing in reach: the keys apply (rotate/move) and the socket line
    // says so — that is the state the strip exists for.
    hud.render(makeSnapshot({ manipulation: { ...empty, heldName: 'Gear', socketState: 'none' } }));
    expect(root.querySelector('.gw-hud-held')?.textContent).toBe('Gear');
    expect(root.querySelector('.gw-hud-bindings')?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(root.querySelector('.gw-hud-socket-text')?.textContent).toBe('No socket in range');

    // Dropping it again hides both, with the keys still sourced from the binding map.
    hud.render(makeSnapshot({ manipulation: empty }));
    expect(root.querySelector('.gw-hud-confirm-key')?.textContent).toBe('E');
    expect(root.querySelector('.gw-hud-bindings')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-socket')?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });

  it('shows hint text only at a non-zero ladder level and toggles validity classes', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ hint: { level: 1, levelName: 'Environmental cue', text: 'The gate is dark.', keyLabel: 'H', scannerState: 'locked', scannerText: null } }));
    expect(root.querySelector('.gw-hud-hint-text')?.textContent).toBe('The gate is dark.');
    expect(root.querySelector('.gw-hud-hint-text')?.classList.contains('gw-hud-hidden')).toBe(false);

    hud.render(makeSnapshot({ focus: { targetName: 'x', verb: null, keyLabel: null, valid: false } }));
    const validity = root.querySelector('.gw-hud-focus-validity');
    expect(validity?.textContent).toBe('✕ not compatible');
    expect(validity?.classList.contains('gw-hud-focus-validity--invalid')).toBe(true);

    root.remove();
  });

  it('is idempotent for an unchanged snapshot (change-only writes, §33.2 rule 5)', () => {
    const { root, hud } = mountHud();
    const snapshot = makeSnapshot();
    hud.render(snapshot);

    const materialRow = root.querySelector('.gw-hud-material');
    const partsBefore = root.querySelector('.gw-hud-parts')?.textContent;
    expect(materialRow).not.toBeNull();

    hud.render(snapshot);
    hud.render(snapshot);

    // Same DOM rows, same texts: no pooling churn, no rewrite.
    expect(root.querySelector('.gw-hud-material')).toBe(materialRow);
    expect(root.querySelectorAll('.gw-hud-material')).toHaveLength(1);
    expect(root.querySelector('.gw-hud-parts')?.textContent).toBe(partsBefore);

    root.remove();
  });
});

describe('Hud — pooled resource rows', () => {
  it('grows the pool on demand and hides (never removes) surplus rows', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        resources: {
          partsHeld: 1,
          partsRequired: 1,
          materials: [
            { kind: 'copper', count: 3 },
            { kind: 'steel', count: 1 }
          ],
          blueprints: [],
          upgrades: []
        }
      })
    );

    const rows = root.querySelectorAll('.gw-hud-material');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('copper');
    expect(rows[1]?.textContent).toContain('steel');

    // Down to one entry: the surplus row is hidden, still in the DOM (pooled).
    hud.render(
      makeSnapshot({
        resources: {
          partsHeld: 1,
          partsRequired: 1,
          materials: [{ kind: 'copper', count: 9 }],
          blueprints: [],
          upgrades: []
        }
      })
    );
    expect(root.querySelectorAll('.gw-hud-material')).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('9');
    expect(rows[1]?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });

  it('pools blueprint rows the same way', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        resources: {
          partsHeld: 0,
          partsRequired: 0,
          materials: [],
          blueprints: ['blueprint/scanner'],
          upgrades: []
        }
      })
    );
    expect(root.querySelector('.gw-hud-blueprint')?.textContent).toBe('blueprint/scanner');

    hud.render(makeSnapshot());
    expect(root.querySelectorAll('.gw-hud-blueprint')).toHaveLength(1);
    expect(root.querySelector('.gw-hud-blueprint')?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });
});

describe('Hud — field log (§12.2 discovered clues)', () => {
  it('hides the surface while nothing is discovered, then reports the count it holds', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ log: { entries: [] } }));
    expect(root.querySelector('.gw-hud-log')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelectorAll('.gw-hud-log-entry')).toHaveLength(0);

    hud.render(
      makeSnapshot({
        log: {
          entries: [
            { id: 'clue/a', title: 'First', text: 'one' },
            { id: 'clue/b', title: 'Second', text: 'two' }
          ]
        }
      })
    );
    expect(root.querySelector('.gw-hud-log')?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(root.querySelector('.gw-hud-log-heading')?.textContent).toBe('Field log — 2 entries');
    expect(root.querySelectorAll('.gw-hud-log-entry')).toHaveLength(2);

    root.remove();
  });

  it('pools rows and hides surplus ones when the set shrinks (New Game)', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        log: {
          entries: [
            { id: 'clue/a', title: 'First', text: 'one' },
            { id: 'clue/b', title: 'Second', text: 'two' }
          ]
        }
      })
    );
    const rows = root.querySelectorAll<HTMLElement>('.gw-hud-log-entry');
    expect(rows).toHaveLength(2);

    hud.render(makeSnapshot({ log: { entries: [{ id: 'clue/a', title: 'First', text: 'one' }] } }));
    // Same pooled elements, surplus hidden rather than removed.
    expect(root.querySelectorAll('.gw-hud-log-entry')).toHaveLength(2);
    expect(root.querySelector('.gw-hud-log-entry')).toBe(rows[0]);
    expect(rows[1]?.classList.contains('gw-hud-hidden')).toBe(true);

    // And a New Game (empty) hides the surface without emptying the pool.
    hud.render(makeSnapshot({ log: { entries: [] } }));
    expect(root.querySelector('.gw-hud-log')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelectorAll('.gw-hud-log-entry')).toHaveLength(2);

    root.remove();
  });

  it('is unchanged-signature cheap and hides a wordless entry line', () => {
    const { root, hud } = mountHud();
    // An id whose content could not be resolved carries no words: the title line stays,
    // the text line is hidden rather than rendering an empty paragraph.
    hud.render(makeSnapshot({ log: { entries: [{ id: 'clue/ghost', title: 'clue/ghost', text: '' }] } }));
    const row = root.querySelector('.gw-hud-log-entry');
    const title = root.querySelector('.gw-hud-log-title');
    expect(title?.textContent).toBe('clue/ghost');
    expect(root.querySelector('.gw-hud-log-text')?.classList.contains('gw-hud-hidden')).toBe(true);

    hud.render(makeSnapshot({ log: { entries: [{ id: 'clue/ghost', title: 'clue/ghost', text: '' }] } }));
    expect(root.querySelector('.gw-hud-log-entry')).toBe(row);
    expect(root.querySelector('.gw-hud-log-title')).toBe(title);

    root.remove();
  });
});

describe('Hud — toasts (§33.1)', () => {
  it('appends a notice with kind data and written severity, never colour alone', () => {
    const { root, hud } = mountHud();
    hud.toast('Blueprint unlocked: scanner', 'info');

    const toast = root.querySelector('.gw-hud-toast');
    expect(toast).not.toBeNull();
    expect(toast?.getAttribute('data-kind')).toBe('info');
    expect(toast?.textContent).toContain('Info');
    expect(toast?.textContent).toContain('Blueprint unlocked: scanner');

    root.remove();
  });

  it('compacts verbose pointer-lock refusal toasts into a sleek pill chip with raw error tooltip', () => {
    const { root, hud } = mountHud();
    const raw =
      'Mouse capture unavailable (NotAllowedError: A user gesture is required to request Pointer Lock.) — look still works over the canvas.';
    hud.toast(raw, 'warn');

    const toast = root.querySelector<HTMLElement>('.gw-hud-toast');
    expect(toast).not.toBeNull();
    expect(toast?.dataset['compact']).toBe('true');
    expect(toast?.title).toBe(raw);
    expect(toast?.querySelector('.gw-hud-toast-kind')?.textContent).toBe('Mouse');
    expect(toast?.querySelector('.gw-hud-toast-text')?.textContent).toBe('Pointer lock off — move mouse to look');
    root.remove();
  });

  it('caps the visible buffer at four, dropping the oldest', () => {
    const { root, hud } = mountHud();
    for (let index = 0; index < 6; index += 1) hud.toast(`notice ${index}`);

    const toasts = root.querySelectorAll('.gw-hud-toast');
    expect(toasts).toHaveLength(4);
    expect(toasts[0]?.textContent).toContain('notice 2');
    expect(toasts[3]?.textContent).toContain('notice 5');

    root.remove();
  });

  it('expires toasts through update(dt) using the shared lifetime table', () => {
    const { root, hud } = mountHud();
    hud.toast('brief', 'info');

    // Just under the lifetime: still visible.
    hud.update(HUD_TOAST_LIFETIME_SECONDS.info - 0.5);
    expect(root.querySelectorAll('.gw-hud-toast')).toHaveLength(1);

    // Past it: gone.
    hud.update(1);
    expect(root.querySelectorAll('.gw-hud-toast')).toHaveLength(0);

    root.remove();
  });

  it('treats a non-finite or negative frame delta as zero elapsed time', () => {
    const { root, hud } = mountHud();
    hud.toast('stays', 'warn');

    hud.update(Number.NaN);
    hud.update(-1);
    expect(root.querySelectorAll('.gw-hud-toast')).toHaveLength(1);

    // It still expires normally afterwards — the bad frames simply did not count.
    hud.update(HUD_TOAST_LIFETIME_SECONDS.warn + 0.1);
    expect(root.querySelectorAll('.gw-hud-toast')).toHaveLength(0);

    root.remove();
  });
});

describe('Hud — intents out (§33.2 rule 2)', () => {
  it('reports hint requests from the button click', () => {
    const { root, hud } = mountHud();
    const onHint = vi.fn();
    hud.onHintRequest(onHint);

    hud.render(makeSnapshot());
    root.querySelector<HTMLButtonElement>('.gw-hud-hint-button')?.click();

    expect(onHint).toHaveBeenCalledTimes(1);

    root.remove();
  });

  it('keeps the scanner locked until the blueprint exists, then reports its intent', () => {
    const { root, hud } = mountHud();
    const onScanner = vi.fn();
    hud.onScannerRequest(onScanner);
    const button = root.querySelector<HTMLButtonElement>('.gw-hud-scanner-button');

    hud.render(makeSnapshot());
    expect(button?.disabled).toBe(true);
    expect(button?.classList.contains('gw-hud-scanner--locked')).toBe(true);
    expect(button?.textContent).toContain('blueprint');

    hud.render(
      makeSnapshot({
        hint: {
          level: 0,
          levelName: 'Environmental cue',
          text: null,
          keyLabel: 'H',
          scannerState: 'ready',
          scannerText: null
        }
      })
    );
    expect(button?.disabled).toBe(false);
    expect(button?.classList.contains('gw-hud-scanner--locked')).toBe(false);
    expect(button?.textContent).toContain('Scanner ready');
    button?.click();
    expect(onScanner).toHaveBeenCalledTimes(1);

    root.remove();
  });

  it('spells out the scanner reveal and its cooldown, so a refusal is never silent (§29.2)', () => {
    const { root, hud } = mountHud();
    const button = root.querySelector<HTMLButtonElement>('.gw-hud-scanner-button');
    const text = root.querySelector('.gw-hud-scanner-text');

    // Scanning: the button says so, and the line carries the revealed requirement's words.
    hud.render(
      makeSnapshot({
        hint: {
          level: 0,
          levelName: 'Environmental cue',
          text: null,
          keyLabel: 'H',
          scannerState: 'scanning',
          scannerText: 'Bridge the two shafts: mount the gear in the mesh socket.'
        }
      })
    );
    expect(button?.textContent).toContain('Scanning');
    expect(button?.classList.contains('gw-hud-scanner--scanning')).toBe(true);
    expect(button?.disabled).toBe(false);
    expect(text?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(text?.textContent).toContain('Bridge the two shafts');

    // Cooling: the same button reads as recharging, and the reveal line goes away.
    hud.render(
      makeSnapshot({
        hint: {
          level: 0,
          levelName: 'Environmental cue',
          text: null,
          keyLabel: 'H',
          scannerState: 'cooling',
          scannerText: null
        }
      })
    );
    expect(button?.textContent).toContain('recharging');
    expect(button?.classList.contains('gw-hud-scanner--cooling')).toBe(true);
    expect(text?.classList.contains('gw-hud-hidden')).toBe(true);

    root.remove();
  });
});

describe('Hud — entry pointer guidance (Bug 21)', () => {
  it('stays hidden while no guidance is owed', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ entry: null }));

    expect(root.querySelector('.gw-hud-entry')?.classList.contains('gw-hud-hidden')).toBe(true);
    root.remove();
  });

  it('names the click-to-capture contract before the mouse is captured', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ entry: { pointerLocked: false, pointerLockUnavailable: false } }));

    const line = root.querySelector('.gw-hud-entry');
    expect(line?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(line?.textContent).toContain('capture the mouse');
    root.remove();
  });

  it('falls back to the no-capture wording when the browser refused the lock', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ entry: { pointerLocked: false, pointerLockUnavailable: true } }));

    const line = root.querySelector('.gw-hud-entry');
    expect(line?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(line?.textContent).toContain('without mouse capture');
    root.remove();
  });

  it('hides the moment the capture is live, and never comes back on a steady render', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ entry: { pointerLocked: true, pointerLockUnavailable: false } }));
    expect(root.querySelector('.gw-hud-entry')?.classList.contains('gw-hud-hidden')).toBe(true);

    // Same snapshot again: the change-only writer must not un-hide or rewrite it.
    hud.render(makeSnapshot({ entry: { pointerLocked: true, pointerLockUnavailable: false } }));
    expect(root.querySelector('.gw-hud-entry')?.classList.contains('gw-hud-hidden')).toBe(true);
    root.remove();
  });
});

describe('Hud — no injected markup (§33.2)', () => {
  it('renders a hostile string as text, never as markup', () => {
    const { root, hud } = mountHud();
    const hostile = '<img src=x onerror="window.__pwned=1">';
    hud.render(
      makeSnapshot({
        focus: { targetName: hostile, verb: null, keyLabel: null, valid: null },
        objective: { puzzleTitle: hostile, state: null, failedText: hostile, meter: null },
        log: { entries: [{ id: 'clue/x', title: hostile, text: hostile }] }
      })
    );
    hud.toast(hostile, 'warn');

    expect(root.querySelectorAll('img')).toHaveLength(0);
    expect(root.querySelector('.gw-hud-focus-name')?.textContent).toBe(hostile);
    expect(root.querySelector('.gw-hud-objective-failure-text')?.textContent).toBe(hostile);
    expect(root.querySelector('.gw-hud-log-title')?.textContent).toBe(hostile);
    expect(root.querySelector('.gw-hud-log-text')?.textContent).toBe(hostile);
    expect(root.querySelector('.gw-hud-toast-text')?.textContent).toBe(hostile);

    root.remove();
  });
});

describe('Hud — the weapon block (weapons pass)', () => {
  const VIEW: HudWeaponView = {
    name: 'Rivet',
    classLabel: 'Assault rifle',
    magazine: 12,
    magazineSize: 30,
    reserve: 90,
    fireModeLabel: 'AUTO',
    canCycleFireMode: true,
    activeSlot: 1,
    slotNames: ['Rivet', 'Sledge', 'Longshot'],
    reloading: false,
    reloadProgress: 0,
    adsBlend: 0,
    spread: 0.02,
    canFire: true,
    notice: null
  };

  it('stays hidden with no weapon composed (?guns=0), reticle at its authored size', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ weapon: null }));
    expect(root.querySelector('.gw-hud-weapon')?.classList.contains('gw-hud-hidden')).toBe(true);
    expect(root.querySelector('.gw-hud-reticle')?.getAttribute('style') ?? '').toContain('--gw-reticle-gap: 0px');
    root.remove();
  });

  it('writes the ammo, mode, slot chips and a spread-shaped reticle', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ weapon: VIEW }));

    expect(root.querySelector('.gw-hud-weapon')?.classList.contains('gw-hud-hidden')).toBe(false);
    expect(root.querySelector('.gw-hud-weapon-name')?.textContent).toBe('Rivet');
    expect(root.querySelector('.gw-hud-weapon-class')?.textContent).toBe('Assault rifle');
    expect(root.querySelector('.gw-hud-weapon-ammo')?.textContent).toBe('12 / 90');
    // More than one mode to cycle: the key is named, because a mode the player cannot see
    // is a mode they cannot use.
    expect(root.querySelector('.gw-hud-weapon-mode')?.textContent).toBe('AUTO · B');
    expect(root.querySelector('.gw-hud-weapon-state')?.textContent).toBe('READY');

    const chips = [...root.querySelectorAll('.gw-hud-weapon-slots li')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['1 Rivet', '2 Sledge', '3 Longshot']);
    // The held slot is marked by a class (weight), never by colour alone (§33.2 rule 4).
    expect(chips[1]?.classList.contains('gw-hud-weapon-slot--active')).toBe(true);
    expect(chips[0]?.classList.contains('gw-hud-weapon-slot--active')).toBe(false);
    // Spread is shape: the reticle renders 4 dynamic ticks and its gap is a number, not a colour.
    expect(root.querySelectorAll('.gw-hud-reticle-tick')).toHaveLength(4);
    expect(root.querySelector('.gw-hud-reticle')?.getAttribute('style') ?? '').toContain('--gw-reticle-gap: 35px');
    root.remove();
  });

  it('says why a trigger did nothing, and shows a reload as it happens', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ weapon: { ...VIEW, magazine: 0, canFire: false, notice: 'Empty — reload' } }));
    const state = root.querySelector('.gw-hud-weapon-state');
    expect(state?.textContent).toBe('Empty — reload');
    expect(state?.classList.contains('gw-hud-weapon-state--notice')).toBe(true);

    hud.render(
      makeSnapshot({
        weapon: { ...VIEW, reloading: true, reloadProgress: 0.42, notice: 'Empty — reload' }
      })
    );
    // A reload outranks the notice: the player is already doing the thing the notice asked for.
    expect(state?.textContent).toBe('RELOADING 42%');
    expect(state?.classList.contains('gw-hud-weapon-state--reloading')).toBe(true);
    root.remove();
  });

  it('marks the sights-up stance on the reticle', () => {
    const { root, hud } = mountHud();
    hud.render(makeSnapshot({ weapon: { ...VIEW, adsBlend: 1 } }));
    expect(root.querySelector('.gw-hud-reticle')?.classList.contains('gw-hud-reticle--ads')).toBe(true);
    hud.render(makeSnapshot({ weapon: { ...VIEW, adsBlend: 0.2 } }));
    expect(root.querySelector('.gw-hud-reticle')?.classList.contains('gw-hud-reticle--ads')).toBe(false);
    root.remove();
  });

  it('renders scope SVG overlays (2x/3x/4x), hold-breath indicator, and hides when 1x, hipfire, carrying, or ?guns=0', () => {
    const { root, hud } = mountHud();
    const emptyHands = {
      heldName: null,
      rotateKey: 'Q',
      confirmKey: 'E',
      cancelKey: 'Esc',
      socketState: 'none' as const
    };
    const scopeEl = root.querySelector<HTMLElement>('.gw-hud-scope')!;
    const reticle = root.querySelector<HTMLElement>('.gw-hud-reticle')!;
    const breath = root.querySelector<HTMLElement>('.gw-hud-scope-breath')!;

    // Hidden at 1x even when scopeActive is true.
    hud.render(makeSnapshot({ manipulation: emptyHands, weapon: { ...VIEW, scope: '1x', scopeActive: true } }));
    expect(scopeEl.classList.contains('gw-hud-hidden')).toBe(true);
    expect(reticle.classList.contains('gw-hud-hidden')).toBe(false);

    // Hidden when not ADS (scopeActive false).
    hud.render(makeSnapshot({ manipulation: emptyHands, weapon: { ...VIEW, scope: '2x', scopeActive: false } }));
    expect(scopeEl.classList.contains('gw-hud-hidden')).toBe(true);

    // Visible for 2x/3x/4x with matching SVG and hidden hipfire reticle.
    for (const zoom of ['2x', '3x', '4x'] as const) {
      hud.render(
        makeSnapshot({
          manipulation: emptyHands,
          weapon: { ...VIEW, scope: zoom, scopeActive: true, holdingBreath: zoom === '4x' }
        })
      );
      expect(scopeEl.classList.contains('gw-hud-hidden'), zoom).toBe(false);
      expect(scopeEl.getAttribute('data-scope'), zoom).toBe(zoom);
      expect(reticle.classList.contains('gw-hud-hidden'), zoom).toBe(true);
      expect(
        root.querySelector(`.gw-hud-scope-svg--${zoom}`)?.classList.contains('gw-hud-hidden'),
        zoom
      ).toBe(false);
      expect(breath.classList.contains('gw-hud-hidden'), zoom).toBe(zoom !== '4x');
    }

    // Hidden when carrying a part.
    hud.render(makeSnapshot({ weapon: { ...VIEW, scope: '4x', scopeActive: true, holdingBreath: true } }));
    expect(scopeEl.classList.contains('gw-hud-hidden')).toBe(true);
    expect(reticle.classList.contains('gw-hud-hidden')).toBe(false);

    // Hidden when weapon is null (?guns=0).
    hud.render(makeSnapshot({ manipulation: emptyHands, weapon: null }));
    expect(scopeEl.classList.contains('gw-hud-hidden')).toBe(true);
    expect(breath.classList.contains('gw-hud-hidden')).toBe(true);
    root.remove();
  });

  it('renders Scope + Mag chips, hint line, melee state, and X hitmarker flash with clamping', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        weapon: {
          ...VIEW,
          scope: '3x',
          magMod: 'ext-quickdraw',
          meleeActive: true,
          hitMarker: 0.75
        }
      })
    );

    const scopeChip = root.querySelector('.gw-hud-weapon-scope');
    const magChip = root.querySelector('.gw-hud-weapon-mag');
    expect(scopeChip?.textContent).toBe('OPTIC 3x');
    expect(scopeChip?.classList.contains('gw-hud-weapon-chip--active')).toBe(true);
    expect(magChip?.textContent).toBe('MAG EXT+QD');
    expect(magChip?.classList.contains('gw-hud-weapon-chip--active')).toBe(true);
    expect(root.querySelector('.gw-hud-weapon-hints')?.textContent).toBe(
      '[T] Scope · [M] Mag · [K] Knife'
    );
    expect(root.querySelector('.gw-hud-weapon-state')?.textContent).toBe('KNIFE SLASH');
    expect(root.querySelector('.gw-hud-weapon-state')?.classList.contains('gw-hud-weapon-state--melee')).toBe(true);

    const hitmarker = root.querySelector<HTMLElement>('.gw-hud-hitmarker')!;
    expect(hitmarker.classList.contains('gw-hud-hidden')).toBe(false);
    expect(hitmarker.style.opacity).toBe('0.75');

    // Clamp > 1 and hide on NaN / 0 / null weapon.
    hud.render(makeSnapshot({ weapon: { ...VIEW, hitMarker: 2 } }));
    expect(hitmarker.style.opacity).toBe('1');
    hud.render(makeSnapshot({ weapon: { ...VIEW, hitMarker: Number.NaN } }));
    expect(hitmarker.classList.contains('gw-hud-hidden')).toBe(true);
    hud.render(makeSnapshot({ weapon: { ...VIEW, hitMarker: 0.5 } }));
    expect(hitmarker.classList.contains('gw-hud-hidden')).toBe(false);
    hud.render(makeSnapshot({ weapon: null }));
    expect(hitmarker.classList.contains('gw-hud-hidden')).toBe(true);
    root.remove();
  });

  it('applies gw-hud-reduced-motion when prefers-reduced-motion matches', () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    try {
      const { root, hud } = mountHud();
      expect(root.querySelector('.gw-hud')?.classList.contains('gw-hud-reduced-motion')).toBe(true);
      expect(root.classList.contains('gw-reduced-motion')).toBe(true);
      hud.render(makeSnapshot({ weapon: { ...VIEW, hitMarker: 0.8 } }));
      expect(root.querySelector<HTMLElement>('.gw-hud-hitmarker')?.style.transform).toBe(
        'translate(-50%, -50%) scale(1)'
      );
      root.remove();
    } finally {
      window.matchMedia = original;
    }
  });

  it('toggles reduced motion live via setReducedMotion and updates active hitmarker immediately', () => {
    const { root, hud } = mountHud();
    const host = root.querySelector('.gw-hud')!;
    const hitmarker = root.querySelector<HTMLElement>('.gw-hud-hitmarker')!;

    hud.render(makeSnapshot({ weapon: { ...VIEW, hitMarker: 0.8 } }));
    expect(host.classList.contains('gw-hud-reduced-motion')).toBe(false);
    expect(root.classList.contains('gw-reduced-motion')).toBe(false);
    expect(hitmarker.style.transform).not.toBe('translate(-50%, -50%) scale(1)');

    hud.setReducedMotion(true);
    expect(host.classList.contains('gw-hud-reduced-motion')).toBe(true);
    expect(root.classList.contains('gw-reduced-motion')).toBe(true);
    expect(hitmarker.style.transform).toBe('translate(-50%, -50%) scale(1)');

    hud.setReducedMotion(false);
    expect(host.classList.contains('gw-hud-reduced-motion')).toBe(false);
    expect(root.classList.contains('gw-reduced-motion')).toBe(false);
    expect(hitmarker.style.transform).not.toBe('translate(-50%, -50%) scale(1)');

    hud.dispose();
    hud.setReducedMotion(true);
    expect(root.classList.contains('gw-reduced-motion')).toBe(false);
    root.remove();
  });

  it('hides .gw-hud-focus surface directly when empty and skips redundant state writes when unchanged', () => {
    const { root, hud } = mountHud();
    const focus = root.querySelector<HTMLElement>('.gw-hud-focus')!;
    const socket = root.querySelector<HTMLElement>('.gw-hud-socket')!;
    const scanner = root.querySelector<HTMLButtonElement>('.gw-hud-scanner-button')!;
    const scopeChip = root.querySelector<HTMLElement>('.gw-hud-weapon-scope')!;

    hud.render(makeSnapshot({ focus: { targetName: '', verb: null, keyLabel: null, valid: null } }));
    expect(focus.classList.contains('gw-hud-hidden')).toBe(true);

    hud.render(makeSnapshot({ focus: { targetName: 'Valve', verb: 'Turn', keyLabel: 'E', valid: true }, weapon: VIEW }));
    expect(focus.classList.contains('gw-hud-hidden')).toBe(false);

    // Re-rendering with same socket/scanner/scope should keep cached classes without churning.
    const socketSpy = vi.spyOn(socket.classList, 'toggle');
    const scannerSpy = vi.spyOn(scanner.classList, 'toggle');
    const scopeSpy = vi.spyOn(scopeChip.classList, 'toggle');
    hud.render(makeSnapshot({ focus: { targetName: 'Valve', verb: 'Turn', keyLabel: 'E', valid: true }, weapon: VIEW }));
    expect(socketSpy).not.toHaveBeenCalled();
    expect(scannerSpy).not.toHaveBeenCalled();
    expect(scopeSpy).not.toHaveBeenCalled();

    // Changing state updates classes correctly.
    hud.render(
      makeSnapshot({
        manipulation: {
          heldName: 'Gear',
          rotateKey: 'Q',
          confirmKey: 'E',
          cancelKey: 'Esc',
          socketState: 'occupied'
        },
        hint: {
          level: 0,
          levelName: 'Environmental cue',
          text: null,
          keyLabel: 'H',
          scannerState: 'ready',
          scannerText: null
        },
        weapon: { ...VIEW, scope: '2x' }
      })
    );
    expect(socket.classList.contains('gw-hud-socket--occupied')).toBe(true);
    expect(scanner.classList.contains('gw-hud-scanner--ready')).toBe(true);
    expect(scopeChip.textContent).toBe('OPTIC 2x');
    expect(scopeChip.classList.contains('gw-hud-weapon-chip--active')).toBe(true);

    root.remove();
  });
});

describe('Hud — overhaul T1.1 bindings', () => {
  it('shows the second rotate key and the drop key when provided, hides them when absent', () => {
    const root = document.createElement('div');
    const hud = new Hud(root);
    hud.render(makeSnapshot({ manipulation: { heldName: 'Gear', rotateKey: 'Q', rotateRightKey: 'F', dropKey: 'R', confirmKey: 'E', cancelKey: 'Esc', socketState: 'none' } }));
    expect(root.querySelector('.gw-hud-rotate-right-key')?.textContent).toBe('F');
    expect(root.querySelector('.gw-hud-drop-key')?.textContent).toBe('R');
    expect(root.querySelector('.gw-hud-drop-binding')?.classList.contains('gw-hud-hidden')).toBe(false);
    hud.render(makeSnapshot({ manipulation: { heldName: 'Gear', rotateKey: 'Q', confirmKey: 'E', cancelKey: 'Esc', socketState: 'none' } }));
    expect(root.querySelector('.gw-hud-drop-binding')?.classList.contains('gw-hud-hidden')).toBe(true);
  });

  it('shows exact target and direction on the machine meter (PLAN-mechanics Task 2.5)', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        objective: {
          puzzleTitle: 'Gear Train',
          state: 'InProgress',
          failedText: null,
          meter: {
            label: 'Rotation',
            value: 1,
            ceiling: 4,
            over: false,
            target: 2,
            spin: 'cw',
            wantedSpin: 'ccw'
          }
        }
      })
    );
    const text = root.querySelector('.gw-hud-objective-meter')?.textContent ?? '';
    expect(text).toContain('1 of 2');
    expect(text).toContain('anticlockwise');
    root.remove();
  });
});

describe('Hud — weapon boundary hardening', () => {
  it('guards non-finite spread and reloadProgress, and refreshes slot chips when names change at equal length', () => {
    const { root, hud } = mountHud();
    hud.render(
      makeSnapshot({
        weapon: {
          name: 'Rivet',
          classLabel: 'Assault rifle',
          magazine: 0,
          magazineSize: 30,
          reserve: 90,
          fireModeLabel: 'AUTO',
          canCycleFireMode: true,
          activeSlot: 0,
          slotNames: ['Rivet', 'Sledge', 'Longshot'],
          reloading: true,
          reloadProgress: Number.NaN,
          adsBlend: 0,
          spread: Number.NaN,
          canFire: false,
          notice: null
        }
      })
    );
    expect(root.querySelector('.gw-hud-reticle')?.getAttribute('style') ?? '').toContain('--gw-reticle-gap: 0px');
    expect(root.querySelector('.gw-hud-weapon-state')?.textContent).toBe('RELOADING 0%');

    // Out-of-range reloadProgress clamps to [0, 100]%.
    hud.render(
      makeSnapshot({
        weapon: {
          name: 'Carbine',
          classLabel: 'Assault rifle',
          magazine: 10,
          magazineSize: 30,
          reserve: 90,
          fireModeLabel: 'AUTO',
          canCycleFireMode: true,
          activeSlot: 0,
          slotNames: ['Carbine', 'Sledge', 'Longshot'],
          reloading: true,
          reloadProgress: 1.5,
          adsBlend: 0,
          spread: 0.01,
          canFire: false,
          notice: null
        }
      })
    );
    expect(root.querySelector('.gw-hud-weapon-state')?.textContent).toBe('RELOADING 100%');
    const chips = [...root.querySelectorAll('.gw-hud-weapon-slots li')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['1 Carbine', '2 Sledge', '3 Longshot']);
    root.remove();
  });

  it('disposes cleanly: removes button listeners, detaches host, clears toasts, and ignores post-dispose calls', () => {
    const { root, hud } = mountHud();
    const hintButton = root.querySelector<HTMLButtonElement>('.gw-hud-hint-button');
    const scannerButton = root.querySelector<HTMLButtonElement>('.gw-hud-scanner-button');
    expect(hintButton).not.toBeNull();
    expect(scannerButton).not.toBeNull();

    const hintRemoveSpy = vi.spyOn(hintButton!, 'removeEventListener');
    const scannerRemoveSpy = vi.spyOn(scannerButton!, 'removeEventListener');
    const hintHandler = vi.fn();
    const scannerHandler = vi.fn();
    hud.onHintRequest(hintHandler);
    hud.onScannerRequest(scannerHandler);
    hud.render(makeSnapshot({ hint: { level: 0, levelName: 'Environmental cue', text: null, keyLabel: 'H', scannerState: 'ready', scannerText: null } }));
    hud.toast('Active notice', 'info');

    hud.dispose();
    // Idempotent second call must not remove listeners twice or throw.
    hud.dispose();

    expect(hintRemoveSpy).toHaveBeenCalledTimes(1);
    expect(hintRemoveSpy).toHaveBeenCalledWith('click', expect.any(Function));
    expect(scannerRemoveSpy).toHaveBeenCalledTimes(1);
    expect(scannerRemoveSpy).toHaveBeenCalledWith('click', expect.any(Function));
    expect(root.querySelector('.gw-hud')).toBeNull();
    expect(hud.lastSnapshot).toBeNull();

    // Even if a retained button reference is clicked or new handlers/calls occur after dispose, nothing fires or mutates.
    const lateHint = vi.fn();
    const lateScanner = vi.fn();
    hud.onHintRequest(lateHint);
    hud.onScannerRequest(lateScanner);
    hintButton!.click();
    scannerButton!.click();
    expect(hintHandler).not.toHaveBeenCalled();
    expect(scannerHandler).not.toHaveBeenCalled();
    expect(lateHint).not.toHaveBeenCalled();
    expect(lateScanner).not.toHaveBeenCalled();

    hud.render(makeSnapshot());
    expect(hud.lastSnapshot).toBeNull();
    hud.toast('After dispose', 'warn');
    hud.update(1);
    expect(root.querySelector('.gw-hud-toast')).toBeNull();

    root.remove();
  });
});
