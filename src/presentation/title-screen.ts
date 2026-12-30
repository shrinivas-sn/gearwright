/**
 * L4 — title screen (PLAN T6.2). Shown at boot over the first rendered frame; the game is
 * paused with reason 'menu' behind it. It reports intents only; main.ts owns the lifecycle.
 */

const TITLE_MARKUP = `
<div class="gw-title-panel">
  <div class="gw-title-eyebrow">INDUSTRIAL RESTORATION</div>
  <h1 class="gw-title-name">GEARWRIGHT</h1>
  <p class="gw-title-tagline">The Great Regulator has stopped and every line it drove is going cold. Restore all four wings of the facility and set the drive turning again.</p>
  <div class="gw-title-roadmap">
    <div class="gw-title-act"><strong>ACT 1</strong><span>Pressure Gallery</span></div>
    <div class="gw-title-act"><strong>ACT 2</strong><span>Thermal &amp; Crucible</span></div>
    <div class="gw-title-act"><strong>ACT 3</strong><span>Regulator Works</span></div>
    <div class="gw-title-act gw-title-act--goal"><strong>FINALE</strong><span>Great Regulator</span></div>
  </div>
  <div class="gw-title-actions">
    <button type="button" class="gw-title-start"></button>
    <button type="button" class="gw-title-new"></button>
    <button type="button" class="gw-title-controls-toggle">Controls</button>
  </div>
  <div class="gw-title-keys">
    <span><kbd>WASD</kbd>/<kbd>Arrows</kbd> Walk</span>
    <span><kbd>2×</kbd>/<kbd>Shift</kbd> Run</span>
    <span><kbd>Space</kbd> Jump / Vault</span>
    <span><kbd>C</kbd>/<kbd>Z</kbd> Crouch / Prone</span>
    <span><kbd>E</kbd> Grab</span>
    <span><kbd>Q</kbd>/<kbd>F</kbd> Rotate</span>
    <span><kbd>R</kbd> Drop</span>
    <span><kbd>H</kbd> Hint</span>
  </div>
  <div class="gw-title-controls gw-title--hidden"></div>
</div>
`;

export class TitleScreen {
  private readonly element: HTMLDivElement;
  private readonly startButton: HTMLButtonElement;
  private readonly newButton: HTMLButtonElement;
  private readonly toggleButton: HTMLButtonElement;
  private readonly controls: HTMLElement;
  private startHandler: (() => void) | null = null;
  private newGameHandler: (() => void) | null = null;
  private newArmed = false;
  private disarmTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly handleStart = (): void => {
    if (this.disposed) return;
    this.startHandler?.();
  };

  private readonly handleToggle = (): void => {
    if (this.disposed) return;
    this.controls.classList.toggle('gw-title--hidden');
  };

  // Two-step confirm: New Game erases progress, so the first click only arms it for 4 s.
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

  constructor(
    root: HTMLElement,
    options: {
      readonly hasSave: boolean;
      readonly controlsTable: HTMLElement;
      readonly version?: string | undefined;
    }
  ) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-title';
    this.element.innerHTML = TITLE_MARKUP;
    root.appendChild(this.element);
    const eyebrow = this.element.querySelector<HTMLElement>('.gw-title-eyebrow');
    if (eyebrow !== null && options.version !== undefined && options.version.trim().length > 0) {
      eyebrow.textContent = `INDUSTRIAL RESTORATION · VERSION ${options.version.trim()}`;
    }
    const start = this.element.querySelector<HTMLButtonElement>('.gw-title-start');
    const fresh = this.element.querySelector<HTMLButtonElement>('.gw-title-new');
    const toggle = this.element.querySelector<HTMLButtonElement>('.gw-title-controls-toggle');
    const controls = this.element.querySelector<HTMLElement>('.gw-title-controls');
    if (start === null || fresh === null || toggle === null || controls === null) {
      throw new Error('ERR-TITLE-01: title skeleton incomplete');
    }
    this.startButton = start;
    this.newButton = fresh;
    this.toggleButton = toggle;
    this.controls = controls;
    this.startButton.textContent = options.hasSave ? 'Continue' : 'Start';
    this.newButton.textContent = 'New game';
    this.newButton.hidden = !options.hasSave;
    this.controls.appendChild(options.controlsTable);
    this.startButton.addEventListener('click', this.handleStart);
    this.toggleButton.addEventListener('click', this.handleToggle);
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

  onStart(handler: () => void): void {
    if (this.disposed) return;
    this.startHandler = handler;
  }

  onNewGame(handler: () => void): void {
    if (this.disposed) return;
    this.newGameHandler = handler;
  }

  get visible(): boolean {
    return !this.disposed && !this.element.classList.contains('gw-title--hidden');
  }

  hide(): void {
    if (this.disposed) return;
    this.disarmNewGame();
    this.element.classList.add('gw-title--hidden');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disarmNewGame();
    this.startButton.removeEventListener('click', this.handleStart);
    this.toggleButton.removeEventListener('click', this.handleToggle);
    this.newButton.removeEventListener('click', this.handleNew);
    this.startHandler = null;
    this.newGameHandler = null;
    this.element.remove();
  }
}
