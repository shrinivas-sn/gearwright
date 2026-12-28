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
    this.summary.textContent = `${totalDone} / ${totalGoal} machines restored`;
    const pct = totalGoal > 0 ? Math.min(100, Math.round((totalDone / totalGoal) * 100)) : 0;
    this.fill.style.width = `${pct}%`;

    const doc = this.element.ownerDocument;
    this.actsRow.replaceChildren();
    for (const act of acts) {
      const chip = doc.createElement('span');
      chip.className = 'gw-tracker-chip';
      if (act.done >= act.total && act.total > 0) chip.dataset.state = 'done';
      else if (act.active) chip.dataset.state = 'active';
      else if (act.unlocked) chip.dataset.state = 'open';
      else chip.dataset.state = 'locked';
      chip.textContent = `${act.label} ${act.done}/${act.total}`;
      this.actsRow.appendChild(chip);
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.element.classList.toggle('gw-tracker--hidden', !visible);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }
}
