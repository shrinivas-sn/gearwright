/**
 * L4 — portable save-code panel mounted inside the pause menu.
 */

export function buildSaveCodePanel(
  doc: Document,
  handlers: {
    readonly onExport: () => string;
    readonly onImport: (code: string) => { readonly ok: true } | { readonly ok: false; readonly reason: string };
    readonly onImported: () => void;
  }
): HTMLElement {
  const panel = doc.createElement('div');
  panel.className = 'gw-save-code gw-pause-noresume';

  const copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'gw-pause-resume gw-pause-noresume';
  copyBtn.textContent = 'Copy save code';

  const field = doc.createElement('textarea');
  field.className = 'gw-save-code-input gw-pause-noresume';
  field.rows = 3;
  field.placeholder = 'Paste a GW1. save code here';

  const loadBtn = doc.createElement('button');
  loadBtn.type = 'button';
  loadBtn.className = 'gw-pause-resume gw-pause-noresume';
  loadBtn.textContent = 'Load this code';

  const status = doc.createElement('p');
  status.className = 'gw-save-code-status';

  let armed = false;
  let disarmTimer: ReturnType<typeof setTimeout> | null = null;
  const disarm = (): void => {
    if (disarmTimer !== null) clearTimeout(disarmTimer);
    disarmTimer = null;
    armed = false;
    loadBtn.textContent = 'Load this code';
  };

  copyBtn.addEventListener('click', () => {
    disarm();
    const code = handlers.onExport();
    field.value = code;
    field.focus();
    field.select();
    const clipboard = doc.defaultView?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      void clipboard.writeText(code).then(
        () => { status.textContent = 'Save code copied.'; },
        () => { status.textContent = 'Select and copy the code above.'; }
      );
    } else {
      status.textContent = 'Select and copy the code above.';
    }
  });

  loadBtn.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      loadBtn.textContent = 'Click again to replace progress';
      disarmTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    const res = handlers.onImport(field.value);
    if (!res.ok) {
      status.textContent = res.reason;
      return;
    }
    status.textContent = 'Save loaded. Reloading...';
    handlers.onImported();
  });

  panel.append(copyBtn, field, loadBtn, status);
  return panel;
}
