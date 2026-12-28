/**
 * L4 — non-blocking top-center brass banner queue for shift start, branch unlocks & act completions.
 */

export interface BannerMessage {
  readonly eyebrow: string;
  readonly headline: string;
  readonly detail: string;
  readonly tone?: 'info' | 'unlock' | 'complete';
  readonly durationMs?: number;
}

export class ActBanner {
  private readonly element: HTMLDivElement;
  private readonly eyebrow: HTMLDivElement;
  private readonly headline: HTMLDivElement;
  private readonly detail: HTMLDivElement;
  private readonly queue: BannerMessage[] = [];
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-banner gw-banner--hidden';
    this.element.setAttribute('role', 'status');
    this.element.setAttribute('aria-live', 'polite');

    this.eyebrow = doc.createElement('div');
    this.eyebrow.className = 'gw-banner-eyebrow';
    this.headline = doc.createElement('div');
    this.headline.className = 'gw-banner-headline';
    this.detail = doc.createElement('div');
    this.detail.className = 'gw-banner-detail';

    this.element.append(this.eyebrow, this.headline, this.detail);
    root.appendChild(this.element);
  }

  push(message: BannerMessage): void {
    if (this.disposed) return;
    this.queue.push(message);
    if (this.activeTimer === null) this.showNext();
  }

  private showNext(): void {
    const next = this.queue.shift();
    if (!next) {
      this.activeTimer = null;
      this.element.classList.add('gw-banner--hidden');
      return;
    }
    this.eyebrow.textContent = next.eyebrow;
    this.headline.textContent = next.headline;
    this.detail.textContent = next.detail;
    this.element.dataset.tone = next.tone ?? 'info';
    this.element.classList.remove('gw-banner--hidden');
    this.activeTimer = setTimeout(() => {
      this.activeTimer = null;
      this.showNext();
    }, next.durationMs ?? 4800);
  }

  get visible(): boolean {
    return !this.disposed && !this.element.classList.contains('gw-banner--hidden');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.activeTimer !== null) clearTimeout(this.activeTimer);
    this.activeTimer = null;
    this.queue.length = 0;
    this.element.remove();
  }
}
