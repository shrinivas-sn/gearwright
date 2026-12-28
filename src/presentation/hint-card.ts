/**
 * L4 — progressive Field Guide Hint Card (v2.0.0).
 * Shows the active puzzle, current hint tier (1/2/3), actionable step guidance, and key badges.
 */

export interface HintCardModel {
  readonly actLabel: string;
  readonly puzzleTitle: string;
  readonly tier: number;
  readonly maxTier: number;
  readonly goalText: string;
  readonly hintText: string;
  readonly hintKey: string;
  readonly grabKey: string;
}

export class HintCard {
  private readonly element: HTMLElement;
  private readonly header: HTMLDivElement;
  private readonly title: HTMLDivElement;
  private readonly tierBadge: HTMLSpanElement;
  private readonly goal: HTMLParagraphElement;
  private readonly body: HTMLParagraphElement;
  private readonly footer: HTMLDivElement;
  private readonly closeBtn: HTMLButtonElement;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private lastKey = '';
  private disposed = false;

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('aside');
    this.element.className = 'gw-hint-card gw-hint-card--hidden';
    this.element.setAttribute('aria-live', 'polite');

    const topRow = doc.createElement('div');
    topRow.className = 'gw-hint-card-top';
    this.header = doc.createElement('div');
    this.header.className = 'gw-hint-card-act';
    this.tierBadge = doc.createElement('span');
    this.tierBadge.className = 'gw-hint-card-tier';
    this.closeBtn = doc.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'gw-hint-card-close';
    this.closeBtn.textContent = '×';
    this.closeBtn.setAttribute('aria-label', 'Close hint');
    this.closeBtn.addEventListener('click', () => this.hide());
    topRow.append(this.header, this.tierBadge, this.closeBtn);

    this.title = doc.createElement('div');
    this.title.className = 'gw-hint-card-title';
    this.goal = doc.createElement('p');
    this.goal.className = 'gw-hint-card-goal';
    this.body = doc.createElement('p');
    this.body.className = 'gw-hint-card-body';
    this.footer = doc.createElement('div');
    this.footer.className = 'gw-hint-card-footer';

    this.element.append(topRow, this.title, this.goal, this.body, this.footer);
    root.appendChild(this.element);
  }

  show(model: HintCardModel, autoHideMs = 12_000): void {
    if (this.disposed) return;
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    const maxTier = Math.max(1, Math.floor(model.maxTier));
    const tier = Math.max(1, Math.min(maxTier, Math.floor(model.tier)));
    const goalText = model.goalText.trim();
    const hintText = model.hintText.trim();
    // Never duplicate identical goal/hint copy (e.g. when the caller falls back to goalText).
    const sameCopy =
      goalText.length > 0 &&
      hintText.length > 0 &&
      goalText.toLowerCase() === hintText.toLowerCase();
    const displayGoal = sameCopy || goalText.length === 0 ? '' : goalText;
    const displayBody = hintText.length > 0 ? hintText : goalText;
    const footerText =
      tier < maxTier
        ? `${model.hintKey} next clue · ${model.grabKey} grab/use`
        : `Follow compass ◆/◇ · ${model.grabKey} grab/use`;
    const key = `${model.actLabel}|${tier}/${maxTier}|${model.puzzleTitle}|${displayGoal}|${displayBody}|${footerText}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.header.textContent = model.actLabel;
      this.tierBadge.textContent = `HINT ${tier} / ${maxTier}`;
      this.title.textContent = model.puzzleTitle;
      this.goal.textContent = displayGoal;
      this.goal.classList.toggle('gw-hint-card-goal--hidden', displayGoal.length === 0);
      this.body.textContent = displayBody;
      this.body.classList.toggle('gw-hint-card-body--hidden', displayBody.length === 0);
      this.footer.textContent = footerText;
    }
    if (this.element.classList.contains('gw-hint-card--hidden')) {
      this.element.classList.remove('gw-hint-card--hidden');
    }
    if (autoHideMs > 0) {
      this.hideTimer = setTimeout(() => this.hide(), autoHideMs);
    }
  }

  hide(): void {
    if (this.disposed) return;
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.element.classList.add('gw-hint-card--hidden');
  }

  get visible(): boolean {
    return !this.disposed && !this.element.classList.contains('gw-hint-card--hidden');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hide();
    this.element.remove();
  }
}
