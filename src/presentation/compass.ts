/**
 * L4 — PUBG-style top-center industrial compass with live objective waypoint diamond & distance.
 * Pure maths exported for unit tests; zero simulation writes.
 */

export type WaypointKind = 'part' | 'socket' | 'action' | 'goal';

export interface CompassWaypoint {
  readonly x: number;
  readonly z: number;
  readonly kind: WaypointKind;
  readonly label: string;
}

export interface BearingInfo {
  /** Signed relative angle in degrees: 0 = straight ahead, -90 = left, +90 = right. */
  readonly relDeg: number;
  readonly distanceM: number;
  /** True when within the visible compass arc (-65..+65 deg). */
  readonly onStrip: boolean;
}

const RAD_TO_DEG = 180 / Math.PI;
const STRIP_HALF_FOV_DEG = 65;

function wrapDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/**
 * Compute world bearing relative to Gearwright's camera yaw convention
 * (yaw = 0 faces -Z, right is +X; positive yaw turns counter-clockwise / left).
 */
export function computeBearing(
  from: { readonly x: number; readonly z: number },
  to: { readonly x: number; readonly z: number },
  cameraYaw: number
): BearingInfo {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distanceM = Math.hypot(dx, dz);
  // Target heading in camera-yaw space (atan2(-dx, -dz) matches PlayerController facingYaw).
  const targetYaw = Math.atan2(-dx, -dz);
  // Relative right angle: turning right decreases yaw, so (cameraYaw - targetYaw) > 0 means right.
  const relDeg = wrapDeg((cameraYaw - targetYaw) * RAD_TO_DEG);
  return {
    relDeg,
    distanceM,
    onStrip: Math.abs(relDeg) <= STRIP_HALF_FOV_DEG
  };
}

const CARDINALS: ReadonlyArray<{ readonly deg: number; readonly label: string }> = [
  { deg: 0, label: 'N' },
  { deg: 45, label: 'NE' },
  { deg: 90, label: 'E' },
  { deg: 135, label: 'SE' },
  { deg: 180, label: 'S' },
  { deg: -135, label: 'SW' },
  { deg: -90, label: 'W' },
  { deg: -45, label: 'NW' }
];

const KIND_SYMBOL: Readonly<Record<WaypointKind, string>> = {
  part: '◆',
  socket: '◇',
  action: '▲',
  goal: '★'
};

export class CompassBar {
  private readonly element: HTMLDivElement;
  private readonly ticks: HTMLDivElement;
  private readonly marker: HTMLDivElement;
  private readonly markerIcon: HTMLSpanElement;
  private readonly markerDist: HTMLSpanElement;
  private readonly markerLabel: HTMLDivElement;
  private readonly cardinalEls: Array<{
    deg: number;
    el: HTMLSpanElement;
    lastLeft: string;
    lastOpacity: string;
  }> = [];
  private lastMarkerVisible = false;
  private lastMarkerLeft = '';
  private lastMarkerKind = '';
  private lastIconText = '';
  private lastDistText = '';
  private lastLabelText = '';
  private lastVisible = true;
  private disposed = false;

  constructor(root: HTMLElement) {
    const doc = root.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'gw-compass';
    this.element.setAttribute('aria-label', 'Compass and objective direction');

    this.ticks = doc.createElement('div');
    this.ticks.className = 'gw-compass-ticks';
    for (const c of CARDINALS) {
      const span = doc.createElement('span');
      span.className = c.label.length === 1 ? 'gw-compass-cardinal' : 'gw-compass-intercardinal';
      span.textContent = c.label;
      this.ticks.appendChild(span);
      this.cardinalEls.push({ deg: c.deg, el: span, lastLeft: '', lastOpacity: '' });
    }

    const centerPip = doc.createElement('div');
    centerPip.className = 'gw-compass-center';

    this.marker = doc.createElement('div');
    this.marker.className = 'gw-compass-waypoint gw-compass--hidden';
    this.markerIcon = doc.createElement('span');
    this.markerIcon.className = 'gw-compass-wp-icon';
    this.markerDist = doc.createElement('span');
    this.markerDist.className = 'gw-compass-wp-dist';
    this.marker.append(this.markerIcon, this.markerDist);

    this.markerLabel = doc.createElement('div');
    this.markerLabel.className = 'gw-compass-label gw-compass--hidden';

    this.element.append(this.ticks, centerPip, this.marker, this.markerLabel);
    root.appendChild(this.element);
  }

  update(
    player: { readonly x: number; readonly z: number },
    cameraYaw: number,
    waypoint: CompassWaypoint | null
  ): void {
    if (this.disposed) return;
    // Camera heading degrees clockwise from North (-Z): 0=N, 90=E, 180=S, -90=W.
    const headingDeg = wrapDeg(-cameraYaw * RAD_TO_DEG);
    for (let i = 0; i < this.cardinalEls.length; i += 1) {
      const entry = this.cardinalEls[i]!;
      const rel = wrapDeg(entry.deg - headingDeg);
      if (Math.abs(rel) > STRIP_HALF_FOV_DEG) {
        if (entry.lastOpacity !== '0') {
          entry.lastOpacity = '0';
          entry.el.style.opacity = '0';
        }
      } else {
        const left = `${(50 + (rel / STRIP_HALF_FOV_DEG) * 46).toFixed(1)}%`;
        const opacity = Math.max(0.25, 1 - Math.abs(rel) / (STRIP_HALF_FOV_DEG + 10)).toFixed(2);
        if (entry.lastLeft !== left) {
          entry.lastLeft = left;
          entry.el.style.left = left;
        }
        if (entry.lastOpacity !== opacity) {
          entry.lastOpacity = opacity;
          entry.el.style.opacity = opacity;
        }
      }
    }

    if (waypoint === null) {
      if (this.lastMarkerVisible) {
        this.lastMarkerVisible = false;
        this.marker.classList.add('gw-compass--hidden');
        this.markerLabel.classList.add('gw-compass--hidden');
      }
      return;
    }

    const bearing = computeBearing(player, waypoint, cameraYaw);
    const clampedRel = Math.max(-STRIP_HALF_FOV_DEG, Math.min(STRIP_HALF_FOV_DEG, bearing.relDeg));
    const markerLeft = `${(50 + (clampedRel / STRIP_HALF_FOV_DEG) * 46).toFixed(1)}%`;
    if (markerLeft !== this.lastMarkerLeft) {
      this.lastMarkerLeft = markerLeft;
      this.marker.style.left = markerLeft;
    }
    if (waypoint.kind !== this.lastMarkerKind) {
      this.lastMarkerKind = waypoint.kind;
      this.marker.dataset.kind = waypoint.kind;
      this.markerLabel.dataset.kind = waypoint.kind;
    }
    const symbol = KIND_SYMBOL[waypoint.kind];
    if (symbol !== this.lastIconText) {
      this.lastIconText = symbol;
      this.markerIcon.textContent = symbol;
    }
    const roundedDist = Math.max(0, Math.round(bearing.distanceM));
    const distText = `${roundedDist} m`;
    if (distText !== this.lastDistText) {
      this.lastDistText = distText;
      this.markerDist.textContent = distText;
    }
    const labelText = `${symbol} ${waypoint.label} · ${roundedDist} m`;
    if (labelText !== this.lastLabelText) {
      this.lastLabelText = labelText;
      this.markerLabel.textContent = labelText;
    }
    if (!this.lastMarkerVisible) {
      this.lastMarkerVisible = true;
      this.marker.classList.remove('gw-compass--hidden');
      this.markerLabel.classList.remove('gw-compass--hidden');
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.lastVisible === visible) return;
    this.lastVisible = visible;
    this.element.classList.toggle('gw-compass--hidden', !visible);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }
}
