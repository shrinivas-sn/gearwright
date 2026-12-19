/** L4 — fatal boot error panel rendered via safe DOM APIs (zero innerHTML). */

export type FatalDetailPart = string | { readonly code: string };

export function showFatalScreen(
  root: HTMLElement,
  title: string,
  detail: string | ReadonlyArray<FatalDetailPart>
): HTMLDivElement {
  const doc = root.ownerDocument;
  const panel = doc.createElement('div');
  panel.className = 'gw-debug-panel';
  panel.style.cssText = 'top:50%;left:50%;transform:translate(-50%,-50%);max-width:520px;white-space:normal';

  const heading = doc.createElement('strong');
  heading.textContent = title;
  panel.append(heading, doc.createElement('br'), doc.createElement('br'));

  const parts: ReadonlyArray<FatalDetailPart> = typeof detail === 'string' ? [detail] : detail;
  for (const part of parts) {
    if (typeof part === 'string') {
      panel.append(doc.createTextNode(part));
    } else {
      const code = doc.createElement('code');
      code.textContent = part.code;
      panel.append(code);
    }
  }

  root.appendChild(panel);
  return panel;
}
