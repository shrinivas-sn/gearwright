/**
 * L4 DEBUG TOOL — performance overlay (ARCH §37, budget display per §36).
 *
 * Read-only by design (ADR-017): it consumes public snapshots and never reaches
 * into system internals. DOM writes are throttled so the overlay cannot itself
 * distort the frame times it reports.
 */

import type { LifecycleState } from '../core/lifecycle.ts';
import type { LoopStats } from '../core/loop.ts';
import type { BudgetStatus, PerfSnapshot } from '../core/perf.ts';

export interface OverlayData {
  readonly perf: PerfSnapshot;
  readonly loop: LoopStats;
  readonly lifecycle: LifecycleState;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly lights: number;
}

export interface PerfOverlayOptions {
  /** Initial visibility. */
  readonly visible?: boolean;
  /** Key used to toggle (KeyboardEvent.key). */
  readonly toggleKey?: string;
  /** Minimum ms between DOM writes (anti layout-thrash, ARCH §33.2). */
  readonly updateIntervalMs?: number;
}

const DEFAULT_UPDATE_INTERVAL_MS = 250;

export class PerfOverlay {
  private readonly root: HTMLElement;
  private readonly panel: HTMLDivElement;
  private readonly toggleKey: string;
  private readonly escapedToggleKey: string;
  private readonly updateIntervalMs: number;

  private isVisible: boolean;
  private disposed = false;
  private lastWriteMs = Number.NEGATIVE_INFINITY;
  private lastText = '';

  constructor(root: HTMLElement, options: PerfOverlayOptions = {}) {
    this.root = root;
    this.toggleKey = options.toggleKey ?? 'F3';
    this.escapedToggleKey = escapeHtml(this.toggleKey);
    const rawInterval = options.updateIntervalMs;
    this.updateIntervalMs =
      rawInterval !== undefined && Number.isFinite(rawInterval) && rawInterval >= 0
        ? rawInterval
        : DEFAULT_UPDATE_INTERVAL_MS;
    this.isVisible = options.visible ?? true;

    this.panel = root.ownerDocument.createElement('div');
    this.panel.className = 'gw-debug-panel';
    this.panel.setAttribute('role', 'status');
    this.panel.style.display = this.isVisible ? 'block' : 'none';
    root.appendChild(this.panel);

    root.ownerDocument.defaultView?.addEventListener('keydown', this.handleKeyDown);
    this.panel.textContent = 'gearwright · diagnostics\n(waiting for first frame)';
  }

  get visible(): boolean {
    return !this.disposed && this.isVisible;
  }

  toggle(): boolean {
    if (this.disposed) return false;
    this.isVisible = !this.isVisible;
    this.panel.style.display = this.isVisible ? 'block' : 'none';
    if (this.isVisible) {
      this.lastWriteMs = Number.NEGATIVE_INFINITY;
    }
    return this.isVisible;
  }

  update(data: OverlayData, nowMs: number): void {
    if (this.disposed || !this.isVisible || !Number.isFinite(nowMs)) return;
    if (nowMs - this.lastWriteMs < this.updateIntervalMs) return;
    this.lastWriteMs = nowMs;

    const text = this.format(data);
    if (text === this.lastText) return; // change-only writes
    this.lastText = text;
    this.panel.innerHTML = text;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.isVisible = false;
    this.root.ownerDocument.defaultView?.removeEventListener('keydown', this.handleKeyDown);
    this.panel.remove();
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed) return;
    if (event.key === this.toggleKey) {
      this.toggle();
    }
  };

  private format(data: OverlayData): string {
    const { perf, loop, lifecycle, drawCalls, triangles, lights } = data;
    const fps = formatFixed(perf.fps, 1);
    const avg = formatFixed(perf.avgFrameMs, 2);
    const p95 = formatFixed(perf.p95FrameMs, 2);

    return [
      `<strong>gearwright</strong>  ${escapeHtml(lifecycle)}`,
      `${budge(perf.frameStatus, `${fps} fps`)}  avg ${avg} ms  p95 ${p95} ms`,
      `steps/frame ${formatFixed(perf.avgSteps, 2)}  frames ${formatInt(loop.frames)}  steps ${formatInt(loop.steps)}`,
      `backlog drops ${formatInt(loop.droppedBacklog)}`,
      `${budge(perf.drawStatus, `draws ${formatInt(drawCalls)}`)}  ${budge(perf.triangleStatus, `tris ${formatCount(triangles)}`)}  ${budge(perf.lightStatus, `lights ${formatInt(lights)}`)}`,
      `<span class="gw-debug-ok">${this.escapedToggleKey}</span> toggle`
    ].join('\n');
  }
}

function budge(status: BudgetStatus, label: string): string {
  const cls = status === 'ok' ? 'gw-debug-ok' : status === 'warn' ? 'gw-debug-warn' : 'gw-debug-bad';
  const marker = status === 'ok' ? 'ok' : status === 'warn' ? 'watch' : 'over';
  return `<span class="${cls}">${label} (${marker})</span>`;
}

function formatFixed(value: number, digits: number): string {
  return (Number.isFinite(value) && value >= 0 ? value : 0).toFixed(digits);
}

function formatInt(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  return String(Math.round(value));
}

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}