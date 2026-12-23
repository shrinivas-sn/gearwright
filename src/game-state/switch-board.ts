/**
 * L1 game-state owner — lever / switch gate positions (Act 3 & Finale).
 * Engine-free, deterministic, bounded to at most 64 stored string ids.
 */

const MAX_SWITCHES = 64;

export class SwitchBoard {
  private readonly on = new Set<string>();
  private rev = 0;

  toggle(id: string): boolean {
    let next: boolean;
    if (this.on.has(id)) {
      this.on.delete(id);
      next = false;
    } else {
      this.on.add(id);
      next = true;
    }
    this.rev += 1;
    return next;
  }

  isOn(id: string): boolean {
    return this.on.has(id);
  }

  get onIds(): ReadonlyArray<string> {
    return [...this.on].sort();
  }

  get version(): number {
    return this.rev;
  }

  restore(ids: unknown): void {
    this.on.clear();
    if (Array.isArray(ids)) {
      for (const entry of ids) {
        if (typeof entry !== 'string') continue;
        if (this.on.size >= MAX_SWITCHES) break;
        this.on.add(entry);
      }
    }
    this.rev += 1;
  }

  resetAll(): void {
    this.on.clear();
    this.rev += 1;
  }
}
