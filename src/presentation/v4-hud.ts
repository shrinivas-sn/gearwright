/**
 * L4 — lean IGI-style tactical HUD overlay for Gearwright v4.0.0.
 * Strictly DOM builders + `textContent` (zero `innerHTML`), diff-throttled for
 * zero DOM churn on unchanged frames. Load `src/v4.css` from the app entry.
 */

import type { Stance } from '../core/stance.ts';
import type { TaskArchetype } from '../game-state/room-objectives.ts';

export interface V4HudSnapshot {
  readonly roomId: string;
  readonly roomTitle: string;
  readonly roomBrief: string;
  readonly archetype: TaskArchetype;
  readonly roomComplete: boolean;
  readonly stance: Stance;
  readonly inThreatRoom: boolean;
  readonly detection01: number;
  readonly integrity: number;
  readonly nearbyPrompt: string;
  readonly ceilingBlocked: boolean;
}

const ARCHETYPE_BADGE: Readonly<Record<TaskArchetype, { readonly icon: string; readonly label: string }>> = {
  breaker_power: { icon: '⚡', label: 'POWER' },
  terminal_hack: { icon: '⌘', label: 'TERMINAL' },
  stealth_sweep: { icon: '◈', label: 'STEALTH' },
  valve_pressure: { icon: '◎', label: 'PRESSURE' },
  keycard_lock: { icon: '▣', label: 'ACCESS' },
  gear_retrieval: { icon: '◆', label: 'RETRIEVE' }
};

const BRIEF_DURATION_S = 3.0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clampIntegrity(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.min(100, Math.max(0, Math.round(value)));
}

const FRIENDLY_DEF_NAMES: Readonly<Record<string, string>> = {
  'weapon/ar-vanguard': 'Vanguard AR',
  'weapon/smg-rumble': 'Rumble SMG',
  'weapon/dmr-longline': 'Longline DMR',
  'weapon/sniper-tallpine': 'Tallpine Bolt',
  'weapon/shotgun-yardboss': 'Yardboss 12',
  'weapon/pistol-fitter': 'Fitter P9',
  'ammo/762': '7.62mm Ammo',
  'ammo/556': '5.56mm Ammo',
  'ammo/9mm': '9mm Ammo',
  'ammo/12g': '12g Shells',
  'backpack/lv1': 'Lv1 Sling Pack',
  'backpack/lv2': 'Lv2 Field Pack',
  'backpack/lv3': 'Lv3 Armored Pack',
  'utility/fuse-cell': 'Fuse Cell',
  'utility/med-injector': 'Med Injector',
  'utility/core-cell': 'Core Cell'
};

/** Replace known raw defIds (e.g. `weapon/ar-vanguard`, `ammo/762`) with readable labels. */
export function friendlyDefName(defId: string): string {
  const known = FRIENDLY_DEF_NAMES[defId];
  if (known) return known;
  if (defId.startsWith('keycard/')) {
    const slug = defId.slice('keycard/'.length).replace(/-/g, ' ');
    return `${slug.replace(/\b\w/g, (c) => c.toUpperCase())} Keycard`;
  }
  return defId;
}

function formatPrompt(raw: string): string {
  return raw.replace(/\b(?:weapon|ammo|backpack|keycard|utility)\/[a-z0-9-]+/gi, (match) =>
    friendlyDefName(match)
  );
}

function setText(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

export class V4Hud {
  readonly root: HTMLDivElement;
  private readonly briefBanner: HTMLDivElement;
  private readonly briefBadge: HTMLSpanElement;
  private readonly briefTitle: HTMLDivElement;
  private readonly briefLine: HTMLDivElement;
  private readonly objChip: HTMLDivElement;
  private readonly objDot: HTMLSpanElement;
  private readonly objTitle: HTMLSpanElement;
  private readonly objTag: HTMLSpanElement;
  private readonly stealthPill: HTMLDivElement;
  private readonly stealthLabel: HTMLSpanElement;
  private readonly stealthFill: HTMLDivElement;
  private readonly integrityWrap: HTMLDivElement;
  private readonly integrityValue: HTMLSpanElement;
  private readonly integrityFill: HTMLDivElement;
  private readonly promptEl: HTMLDivElement;
  private readonly ceilingEl: HTMLDivElement;

  private lastSignature = '';
  private lastRoomId = '';
  private briefRemaining = 0;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.root = el('div', 'gw-v4-hud');
    this.root.setAttribute('aria-live', 'polite');

    // 1. Compact top-left objective chip
    this.objChip = el('div', 'gw-v4-obj');
    this.objDot = el('span', 'gw-v4-obj-dot');
    this.objTitle = el('span', 'gw-v4-obj-title');
    this.objTag = el('span', 'gw-v4-obj-tag');
    this.objChip.append(this.objDot, this.objTitle, this.objTag);

    // 2. 3-second room briefing banner
    this.briefBanner = el('div', 'gw-v4-brief');
    this.briefBanner.hidden = true;
    this.briefBadge = el('span', 'gw-v4-brief-badge');
    const briefText = el('div', 'gw-v4-brief-text');
    this.briefTitle = el('div', 'gw-v4-brief-title');
    this.briefLine = el('div', 'gw-v4-brief-line');
    briefText.append(this.briefTitle, this.briefLine);
    this.briefBanner.append(this.briefBadge, briefText);

    // 3. Corner stealth / visibility pill
    this.stealthPill = el('div', 'gw-v4-stealth');
    this.stealthPill.hidden = true;
    this.stealthLabel = el('span', 'gw-v4-stealth-label');
    const stealthTrack = el('div', 'gw-v4-track');
    this.stealthFill = el('div', 'gw-v4-fill gw-v4-fill-stealth');
    stealthTrack.appendChild(this.stealthFill);
    this.stealthPill.append(this.stealthLabel, stealthTrack);

    // 4. Integrity bar (subtle/hidden at 100 with no alert)
    this.integrityWrap = el('div', 'gw-v4-integrity');
    this.integrityWrap.hidden = true;
    const integrityHead = el('div', 'gw-v4-integrity-head');
    integrityHead.appendChild(el('span', 'gw-v4-integrity-lbl', 'INTEGRITY'));
    this.integrityValue = el('span', 'gw-v4-integrity-val', '100');
    integrityHead.appendChild(this.integrityValue);
    const integrityTrack = el('div', 'gw-v4-track');
    this.integrityFill = el('div', 'gw-v4-fill gw-v4-fill-integrity');
    integrityTrack.appendChild(this.integrityFill);
    this.integrityWrap.append(integrityHead, integrityTrack);

    // 5. Lower-third contextual [E] prompt + low-ceiling chip
    this.promptEl = el('div', 'gw-v4-prompt');
    this.promptEl.hidden = true;
    this.ceilingEl = el('div', 'gw-v4-ceiling', '▲ LOW CEILING');
    this.ceilingEl.hidden = true;

    this.root.append(
      this.objChip,
      this.briefBanner,
      this.stealthPill,
      this.integrityWrap,
      this.promptEl,
      this.ceilingEl
    );
    container.appendChild(this.root);
  }

  /** True while the room briefing banner is visible. */
  get briefVisible(): boolean {
    return !this.briefBanner.hidden;
  }

  /** Advance briefing banner auto-hide timer (seconds). */
  step(dt: number): void {
    if (this.disposed || this.briefRemaining <= 0) return;
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.briefRemaining = Math.max(0, this.briefRemaining - dt);
    if (this.briefRemaining === 0) {
      this.briefBanner.hidden = true;
      this.objChip.hidden = false;
    }
  }

  /** Update HUD only when the serialized state signature actually changes. */
  update(snap: V4HudSnapshot): void {
    if (this.disposed) return;
    const det = clamp01(snap.detection01);
    const detPct = Math.round(det * 100);
    const integrity = clampIntegrity(snap.integrity);
    const sig = `${snap.roomId}|${snap.roomTitle}|${snap.roomBrief}|${snap.archetype}|${snap.roomComplete ? 1 : 0}|${snap.stance}|${snap.inThreatRoom ? 1 : 0}|${detPct}|${integrity}|${snap.nearbyPrompt}|${snap.ceilingBlocked ? 1 : 0}`;
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;

    const badge = ARCHETYPE_BADGE[snap.archetype];

    // Objective chip
    this.objChip.dataset.done = snap.roomComplete ? '1' : '0';
    setText(this.objTitle, snap.roomTitle);
    setText(this.objTag, `${badge.icon} ${badge.label}`);
    this.objDot.setAttribute('aria-label', snap.roomComplete ? 'Objective complete' : 'Objective active');

    // Briefing banner resets on room change
    if (snap.roomId !== this.lastRoomId) {
      this.lastRoomId = snap.roomId;
      this.briefRemaining = BRIEF_DURATION_S;
      setText(this.briefBadge, `${badge.icon} ${badge.label}`);
      setText(this.briefTitle, snap.roomTitle);
      setText(this.briefLine, snap.roomBrief);
      this.briefBanner.hidden = false;
      this.objChip.hidden = true;
    }

    // Stealth pill: only visible on active detection or low stance inside a threat room
    const showStealth = det > 0.01 || (snap.inThreatRoom && (snap.stance === 'prone' || snap.stance === 'crouch'));
    this.stealthPill.hidden = !showStealth;
    if (showStealth) {
      this.stealthPill.dataset.alert = det >= 0.7 ? 'high' : det >= 0.3 ? 'warn' : 'low';
      setText(this.stealthLabel, `${snap.stance.toUpperCase()} · ${detPct}%`);
      this.stealthFill.style.width = `${detPct}%`;
    }

    // Integrity bar: hidden when healthy (100) and no active alert
    const showIntegrity = integrity < 100 || det > 0.01;
    this.integrityWrap.hidden = !showIntegrity;
    if (showIntegrity) {
      this.integrityWrap.dataset.low = integrity <= 35 ? '1' : '0';
      setText(this.integrityValue, String(integrity));
      this.integrityFill.style.width = `${integrity}%`;
    }

    // Contextual prompt & low-ceiling indicator
    const hasPrompt = snap.nearbyPrompt.length > 0;
    this.promptEl.hidden = !hasPrompt;
    if (hasPrompt) setText(this.promptEl, formatPrompt(snap.nearbyPrompt));
    this.ceilingEl.hidden = !snap.ceilingBlocked;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.remove();
  }
}
