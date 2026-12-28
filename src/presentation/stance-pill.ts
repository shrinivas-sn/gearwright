/**
 * L4 — bottom-left PUBG-style stance & movement state pill.
 */

export interface StanceViewState {
  readonly posture: 'STAND' | 'CROUCH' | 'PRONE' | 'VAULT';
  readonly sprinting: boolean;
  readonly freeLook: boolean;
  readonly shoulder: 'R' | 'L';
  readonly lean: -1 | 0 | 1;
}

export class StancePill {
  private readonly element: HTMLDivElement;
  private readonly postureEl: HTMLSpanElement;
  private readonly tagsEl: HTMLSpanElement;
  private lastKey = '';
  private lastVisible = true;
  private disposed = false;

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-stance-pill';
    this.postureEl = doc.createElement('span');
    this.postureEl.className = 'gw-stance-posture';
    this.tagsEl = doc.createElement('span');
    this.tagsEl.className = 'gw-stance-tags';
    this.element.append(this.postureEl, this.tagsEl);
    root.appendChild(this.element);
  }

  update(state: StanceViewState): void {
    if (this.disposed) return;
    const tags: string[] = [`CAM ${state.shoulder}`];
    if (state.sprinting) tags.push('SPRINT');
    if (state.freeLook) tags.push('FREE LOOK');
    if (state.lean < 0) tags.push('LEAN L');
    if (state.lean > 0) tags.push('LEAN R');
    const key = `${state.posture}|${tags.join('·')}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.postureEl.textContent = state.posture;
    this.element.dataset.posture = state.posture.toLowerCase();
    this.tagsEl.textContent = tags.join(' · ');
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.lastVisible === visible) return;
    this.lastVisible = visible;
    this.element.classList.toggle('gw-stance-pill--hidden', !visible);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }
}
