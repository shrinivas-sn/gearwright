/**
 * L4 — ending screen shown after solving F1. Mirrors TitleScreen: static skeleton,
 * all dynamic text via textContent, two-click confirm for New game, intents only.
 */

export interface EndingStats {
  readonly playtimeSec: number;
  readonly hintsAsked: number;
  readonly machinesRestored: number;
}

export function formatPlayTime(seconds: number): string {
  const totalMin = Math.max(0, Math.floor(seconds / 60));
  if (totalMin < 60) return `${totalMin} min`;
  return `${Math.floor(totalMin / 60)} h ${totalMin % 60} min`;
}

const ENDING_MARKUP = `
<div class="gw-ending-panel" role="dialog" aria-modal="true" aria-labelledby="gw-ending-title">
  <div class="gw-ending-eyebrow">FACILITY RESTORATION COMPLETE</div>
  <h1 class="gw-ending-name" id="gw-ending-title">The Great Regulator turns again</h1>
  <div class="gw-ending-rank"></div>
  <p class="gw-ending-body">Pressure holds. Every turbine spins. All three lines feed the drive. The works are yours.</p>
  <div class="gw-ending-acts">
    <span>✓ Pressure Gallery</span>
    <span>✓ Thermal Line</span>
    <span>✓ Great Crucible</span>
    <span>✓ Regulator Works</span>
    <span>✓ Great Regulator</span>
  </div>
  <div class="gw-ending-stats">
    <p class="gw-ending-time"></p>
    <p class="gw-ending-hints"></p>
    <p class="gw-ending-machines"></p>
  </div>
  <p class="gw-ending-credits">Built with Three.js &amp; Sculta 3D. Full notices in CREDITS.md.</p>
  <div class="gw-ending-actions">
    <button type="button" class="gw-ending-continue">Keep exploring</button>
    <button type="button" class="gw-ending-new">New game</button>
  </div>
</div>
`;

export class EndingScreen {
  private readonly element: HTMLDivElement;
  private readonly timeLine: HTMLElement;
  private readonly hintsLine: HTMLElement;
  private readonly machinesLine: HTMLElement;
  private readonly continueButton: HTMLButtonElement;
  private readonly newButton: HTMLButtonElement;
  private continueHandler: (() => void) | null = null;
  private newGameHandler: (() => void) | null = null;
  private newArmed = false;
  private disarmTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly handleContinue = (): void => {
    if (this.disposed) return;
    this.continueHandler?.();
  };

  private readonly handleNew = (): void => {
    if (this.disposed) return;
    if (!this.newArmed) {
      this.newArmed = true;
      this.newButton.textContent = 'Click again to erase progress';
      this.disarmTimer = setTimeout(() => {
        if (this.disposed) return;
        this.disarmNewGame();
      }, 4000);
      return;
    }
    this.disarmNewGame();
    this.newGameHandler?.();
  };

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-ending gw-ending--hidden';
    this.element.innerHTML = ENDING_MARKUP;
    root.appendChild(this.element);
    const timeLine = this.element.querySelector<HTMLElement>('.gw-ending-time');
    const hintsLine = this.element.querySelector<HTMLElement>('.gw-ending-hints');
    const machinesLine = this.element.querySelector<HTMLElement>('.gw-ending-machines');
    const cont = this.element.querySelector<HTMLButtonElement>('.gw-ending-continue');
    const fresh = this.element.querySelector<HTMLButtonElement>('.gw-ending-new');
    if (timeLine === null || hintsLine === null || machinesLine === null || cont === null || fresh === null) {
      throw new Error('ERR-ENDING-01: ending skeleton incomplete');
    }
    this.timeLine = timeLine;
    this.hintsLine = hintsLine;
    this.machinesLine = machinesLine;
    this.continueButton = cont;
    this.newButton = fresh;
    this.continueButton.addEventListener('click', this.handleContinue);
    this.newButton.addEventListener('click', this.handleNew);
  }

  private disarmNewGame(): void {
    if (this.disarmTimer !== null) {
      clearTimeout(this.disarmTimer);
      this.disarmTimer = null;
    }
    this.newArmed = false;
    this.newButton.textContent = 'New game';
  }

  show(stats: EndingStats): void {
    if (this.disposed) return;
    this.timeLine.textContent = `Time: ${formatPlayTime(stats.playtimeSec)}`;
    this.hintsLine.textContent = `Hints asked: ${stats.hintsAsked}`;
    this.machinesLine.textContent = `Machines restored: ${stats.machinesRestored}`;
    const rankEl = this.element.querySelector<HTMLElement>('.gw-ending-rank');
    if (rankEl !== null) {
      rankEl.textContent =
        stats.hintsAsked <= 3
          ? 'RANK: MASTER GEARWRIGHT'
          : stats.hintsAsked <= 9
            ? 'RANK: SENIOR GEARWRIGHT'
            : 'RANK: SHIFT GEARWRIGHT';
    }
    this.element.classList.remove('gw-ending--hidden');
  }

  hide(): void {
    if (this.disposed) return;
    this.disarmNewGame();
    this.element.classList.add('gw-ending--hidden');
  }

  get visible(): boolean {
    return !this.disposed && !this.element.classList.contains('gw-ending--hidden');
  }

  onContinue(handler: () => void): void {
    if (this.disposed) return;
    this.continueHandler = handler;
  }

  onNewGame(handler: () => void): void {
    if (this.disposed) return;
    this.newGameHandler = handler;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disarmNewGame();
    this.continueButton.removeEventListener('click', this.handleContinue);
    this.newButton.removeEventListener('click', this.handleNew);
    this.continueHandler = null;
    this.newGameHandler = null;
    this.element.remove();
  }
}
