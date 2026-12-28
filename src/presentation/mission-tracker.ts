/**
 * L4 — compact mission progress tracker showing overall end goal (X / 16) and per-act status.
 */

export interface ActProgress {
  readonly label: string;
  readonly done: number;
  readonly total: number;
  readonly active: boolean;
  readonly unlocked: boolean;
}

export class MissionTracker {
  private readonly element: HTMLDivElement;
  private readonly summary: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly actsRow: HTMLDivElement;
  private readonly chipPool: HTMLSpanElement[] = [];
  private lastKey = '';
  private lastSummary = '';
  private lastPct = '';
  private lastVisible = true;
  private disposed = false;

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-tracker';

    const title = doc.createElement('div');
    title.className = 'gw-tracker-title';
    title.textContent = 'GOAL: WAKE THE REGULATOR';

    this.summary = doc.createElement('div');
    this.summary.className = 'gw-tracker-summary';

    const track = doc.createElement('div');
    track.className = 'gw-tracker-bar';
    this.fill = doc.createElement('div');
    this.fill.className = 'gw-tracker-bar-fill';
    track.appendChild(this.fill);

    this.actsRow = doc.createElement('div');
    this.actsRow.className = 'gw-tracker-acts';

    this.element.append(title, this.summary, track, this.actsRow);
    root.appendChild(this.element);
  }

  update(totalDone: number, totalGoal: number, acts: ReadonlyArray<ActProgress>): void {
    if (this.disposed) return;
    let key = `${totalDone}/${totalGoal}`;
    for (let i = 0; i < acts.length; i += 1) {
      const a = acts[i]!;
      const state = a.done >= a.total && a.total > 0 ? 'done' : a.active ? 'active' : a.unlocked ? 'open' : 'locked';
      key += `|${a.label}:${a.done}/${a.total}:${state}`;
    }
    if (key === this.lastKey) return;
    this.lastKey = key;

    const summaryText = `${totalDone} / ${totalGoal} machines restored`;
    if (summaryText !== this.lastSummary) {
      this.lastSummary = summaryText;
      this.summary.textContent = summaryText;
    }

    const pct = `${totalGoal > 0 ? Math.min(100, Math.round((totalDone / totalGoal) * 100)) : 0}%`;
    if (pct !== this.lastPct) {
      this.lastPct = pct;
      this.fill.style.width = pct;
    }

    // Pool and reuse chip nodes instead of replaceChildren() to avoid layout/paint thrashing.
    const doc = this.element.ownerDocument;
    for (let i = 0; i < acts.length; i += 1) {
      const act = acts[i]!;
      let chip = this.chipPool[i];
      if (chip === undefined) {
        chip = doc.createElement('span');
        chip.className = 'gw-tracker-chip';
        this.chipPool.push(chip);
        this.actsRow.appendChild(chip);
      }
      const nextState =
        act.done >= act.total && act.total > 0
          ? 'done'
          : act.active
            ? 'active'
            : act.unlocked
              ? 'open'
              : 'locked';
      if (chip.dataset.state !== nextState) chip.dataset.state = nextState;
      const chipText = `${act.label} ${act.done}/${act.total}`;
      if (chip.textContent !== chipText) chip.textContent = chipText;
      if (chip.hidden) chip.hidden = false;
    }
    for (let i = acts.length; i < this.chipPool.length; i += 1) {
      const chip = this.chipPool[i]!;
      if (!chip.hidden) chip.hidden = true;
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.lastVisible === visible) return;
    this.lastVisible = visible;
    this.element.classList.toggle('gw-tracker--hidden', !visible);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.chipPool.length = 0;
    this.element.remove();
  }
}
