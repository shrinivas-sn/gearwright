/**
 * L4 — key bindings editor panel. Pure presentation (zero gameplay imports): reports
 * rebind and reset intents to the composition root.
 */

export type KeyBindAction =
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

export type KeyBindChange =
  | { readonly action: KeyBindAction; readonly code: string }
  | { readonly reset: true };

const ACTION_LABELS: ReadonlyArray<readonly [KeyBindAction, string]> = [
  ['forward', 'Move forward'],
  ['back', 'Move back'],
  ['left', 'Move left'],
  ['right', 'Move right'],
  ['run', 'Run'],
  ['primary', 'Grab · use · confirm'],
  ['secondary', 'Drop held part'],
  ['rotateLeft', 'Rotate left'],
  ['rotateRight', 'Rotate right'],
  ['hint', 'Hint'],
  ['jump', 'Jump'],
  ['crouch', 'Crouch'],
  ['reload', 'Reload'],
  ['weaponNext', 'Next weapon'],
  ['fireMode', 'Fire mode']
];

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'Escape',
  'KeyP',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5'
]);

function formatKey(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code === 'ShiftLeft') return 'Shift';
  return code;
}

export function buildKeyBindingsPanel(
  doc: Document,
  initial: Readonly<Record<KeyBindAction, string>>,
  onChange: (change: KeyBindChange) => void
): HTMLElement & { syncBindings?: (next: Readonly<Record<KeyBindAction, string>>) => void; dispose?: () => void } {
  const panel = doc.createElement('div') as HTMLDivElement & {
    syncBindings?: (next: Readonly<Record<KeyBindAction, string>>) => void;
    dispose?: () => void;
  };
  panel.className = 'gw-keybinds gw-pause-noresume';

  const buttons = new Map<KeyBindAction, HTMLButtonElement>();
  let current: Record<KeyBindAction, string> = { ...initial };
  let listening: KeyBindAction | null = null;

  const win = doc.defaultView ?? globalThis;
  const stopListening = (): void => {
    if (listening === null) return;
    const prev = listening;
    listening = null;
    const btn = buttons.get(prev);
    if (btn) btn.textContent = formatKey(current[prev]);
  };

  const handleKeyDown = (event: Event): void => {
    if (listening === null) return;
    const keyEvent = event as KeyboardEvent;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    const action = listening;
    stopListening();
    if (!keyEvent.code || FORBIDDEN_KEYS.has(keyEvent.code)) return;
    onChange({ action, code: keyEvent.code });
  };

  win.addEventListener?.('keydown', handleKeyDown, true);

  for (const [action, label] of ACTION_LABELS) {
    const row = doc.createElement('div');
    row.className = 'gw-keybind-row';
    const name = doc.createElement('span');
    name.textContent = label;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'gw-pause-noresume';
    btn.textContent = formatKey(current[action]);
    btn.addEventListener('click', () => {
      stopListening();
      listening = action;
      btn.textContent = 'Press a key...';
    });
    buttons.set(action, btn);
    row.append(name, btn);
    panel.appendChild(row);
  }

  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'gw-keybind-reset gw-pause-resume gw-pause-noresume';
  resetBtn.textContent = 'Reset keys';
  resetBtn.addEventListener('click', () => {
    stopListening();
    onChange({ reset: true });
  });
  panel.appendChild(resetBtn);

  panel.syncBindings = (next) => {
    current = { ...next };
    stopListening();
    for (const [action, btn] of buttons) {
      btn.textContent = formatKey(current[action]);
    }
  };
  panel.dispose = () => {
    stopListening();
    win.removeEventListener?.('keydown', handleKeyDown, true);
  };

  return panel;
}
