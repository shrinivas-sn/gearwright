import { describe, expect, it } from 'vitest';

import { vec3, type Vec3 } from '../../src/core/vec3.ts';
import {
  DOUBLE_TAP_WINDOW_MS,
  InputSystem,
  neutralSample
} from '../../src/gameplay/input-system.ts';
import {
  DEFAULT_PLAYER_TUNING,
  PlayerController,
  type PlayerStepInput
} from '../../src/gameplay/player-controller.ts';
import type {
  CapsuleSpec,
  InteractionHit,
  InteractableVolume,
  MoveResult,
  PhysicsPort,
  RayHit,
  SocketVolume,
  StaticCollider
} from '../../src/ports/physics-port.ts';

class FlatPhysics implements PhysicsPort {
  readonly kind = 'flat-fake';
  moveAndSlide(feet: Vec3, displacement: Vec3, _spec: CapsuleSpec, out: Vec3): MoveResult {
    out.x = feet.x + displacement.x;
    out.y = feet.y + displacement.y;
    out.z = feet.z + displacement.z;
    return { position: out, hitWall: false, hitHead: false, supported: true, groundY: out.y };
  }
  castRay(): RayHit | null { return null; }
  castSphere(): RayHit | null { return null; }
  isPoseValid(): boolean { return true; }
  setStaticColliders(_c: ReadonlyArray<StaticCollider>): void {}
  setCarryableColliders(_c: ReadonlyArray<StaticCollider>): void {}
  setSocketVolumes(_v: ReadonlyArray<SocketVolume>): void {}
  overlapSocketVolumes(): ReadonlyArray<string> { return []; }
  setInteractableVolumes(_v: ReadonlyArray<InteractableVolume>): void {}
  queryInteractionRay(): ReadonlyArray<InteractionHit> { return []; }
  isBoxBlocked(): boolean { return false; }
  dispose(): void {}
}

describe('InputSystem — Arrow keys alongside WASD', () => {
  it('moves identically to WASD in Exploration', () => {
    const input = new InputSystem();
    const pairs: ReadonlyArray<readonly [string, string, number, number]> = [
      ['KeyW', 'ArrowUp', 0, 1],
      ['KeyS', 'ArrowDown', 0, -1],
      ['KeyA', 'ArrowLeft', -1, 0],
      ['KeyD', 'ArrowRight', 1, 0]
    ];

    for (const [wasd, arrow, expectedX, expectedZ] of pairs) {
      const w = input.sample(neutralSample({ held: new Set([wasd]) }), 0);
      const a = input.sample(neutralSample({ held: new Set([arrow]) }), 1000);
      expect(a.moveX).toBe(expectedX);
      expect(a.moveZ).toBe(expectedZ);
      expect(a.moveX).toBe(w.moveX);
      expect(a.moveZ).toBe(w.moveZ);
    }
  });

  it('supports Arrow diagonals and cancels opposing WASD/Arrow keys', () => {
    const input = new InputSystem();
    const diag = input.sample(neutralSample({ held: new Set(['ArrowUp', 'ArrowRight']) }), 0);
    expect(diag.moveX).toBe(1);
    expect(diag.moveZ).toBe(1);

    const cancel = input.sample(neutralSample({ held: new Set(['KeyW', 'ArrowDown']) }), 100);
    expect(cancel.moveZ).toBe(0);

    const cancelX = input.sample(neutralSample({ held: new Set(['KeyA', 'ArrowRight']) }), 200);
    expect(cancelX.moveX).toBe(0);
  });

  it('supports Arrow keys in Manipulation context identically to WASD', () => {
    const input = new InputSystem({ context: 'Manipulation' });
    const up = input.sample(neutralSample({ held: new Set(['ArrowUp']) }), 0);
    expect(up.moveX).toBe(0);
    expect(up.moveZ).toBe(1);
    expect(up.run).toBe(false);

    const backLeft = input.sample(
      neutralSample({ held: new Set(['ArrowDown', 'ArrowLeft']) }),
      500
    );
    expect(backLeft.moveX).toBe(-1);
    expect(backLeft.moveZ).toBe(-1);

    // Double-tap ArrowRight while carrying latches run while held
    expect(
      input.sample(neutralSample({ pressed: new Set(['ArrowRight']), held: new Set(['ArrowRight']) }), 1000).run
    ).toBe(false);
    expect(
      input.sample(neutralSample({ released: new Set(['ArrowRight']) }), 1080).run
    ).toBe(false);
    expect(
      input.sample(neutralSample({ pressed: new Set(['ArrowRight']), held: new Set(['ArrowRight']) }), 1160).run
    ).toBe(true);
    expect(
      input.sample(neutralSample({ held: new Set(['ArrowRight']) }), 1500).run
    ).toBe(true);
    expect(
      input.sample(neutralSample({ released: new Set(['ArrowRight']) }), 1600).run
    ).toBe(false);
  });

  it('does not hijack an arrow key explicitly rebound to another direction', () => {
    const input = new InputSystem({
      bindings: { forward: 'ArrowDown', back: 'ArrowUp' }
    });
    const fwd = input.sample(neutralSample({ held: new Set(['ArrowDown']) }), 0);
    expect(fwd.moveZ).toBe(1);
    const back = input.sample(neutralSample({ held: new Set(['ArrowUp']) }), 100);
    expect(back.moveZ).toBe(-1);
  });
});

describe('InputSystem — 2-type movement (single-tap walk / double-tap run)', () => {
  it('walks on single press and hold of any WASD or Arrow key', () => {
    const keys = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    for (const key of keys) {
      const input = new InputSystem();
      const first = input.sample(neutralSample({ pressed: new Set([key]), held: new Set([key]) }), 0);
      expect(first.run).toBe(false);
      for (let t = 50; t <= 1000; t += 50) {
        expect(input.sample(neutralSample({ held: new Set([key]) }), t).run).toBe(false);
      }
    }
  });

  it('latches run on double-tap of the same key/arrow within window and resets on release', () => {
    for (const key of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      const input = new InputSystem();
      expect(input.sample(neutralSample({ pressed: new Set([key]), held: new Set([key]) }), 0).run).toBe(false);
      expect(input.sample(neutralSample({ released: new Set([key]) }), 70).run).toBe(false);
      expect(
        input.sample(neutralSample({ pressed: new Set([key]), held: new Set([key]) }), 160).run
      ).toBe(true);

      // Stays latched while held, well beyond the double-tap window.
      expect(input.sample(neutralSample({ held: new Set([key]) }), 900).run).toBe(true);
      expect(input.sample(neutralSample({ held: new Set([key]) }), 2000).run).toBe(true);

      // Resets cleanly on release.
      expect(input.sample(neutralSample({ released: new Set([key]) }), 2050).run).toBe(false);
      // Fresh single tap after release is a walk (tap pair was consumed).
      expect(
        input.sample(neutralSample({ pressed: new Set([key]), held: new Set([key]) }), 2120).run
      ).toBe(false);
    }
  });

  it('triggers on exact boundary and ignores slow double-tap outside window', () => {
    const exact = new InputSystem();
    expect(exact.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0).run).toBe(false);
    expect(exact.sample(neutralSample({ released: new Set(['KeyW']) }), 100).run).toBe(false);
    expect(
      exact.sample(
        neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }),
        DOUBLE_TAP_WINDOW_MS
      ).run
    ).toBe(true);

    const slow = new InputSystem();
    expect(slow.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0).run).toBe(false);
    expect(slow.sample(neutralSample({ released: new Set(['KeyW']) }), 100).run).toBe(false);
    expect(
      slow.sample(
        neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }),
        DOUBLE_TAP_WINDOW_MS + 1
      ).run
    ).toBe(false);
  });

  it('uses deterministic internal step clock when nowMs is omitted', () => {
    const fast = new InputSystem();
    expect(fast.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp']) })).run).toBe(false);
    expect(fast.sample(neutralSample({ released: new Set(['ArrowUp']) })).run).toBe(false);
    expect(fast.sample(neutralSample({ held: new Set() })).run).toBe(false);
    // 3 steps later = 100 ms <= 280 ms
    expect(fast.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp']) })).run).toBe(true);

    const slow = new InputSystem();
    expect(slow.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp']) })).run).toBe(false);
    slow.sample(neutralSample({ released: new Set(['ArrowUp']) }));
    // 9 steps total = 300 ms > 280 ms
    for (let i = 0; i < 7; i += 1) slow.sample(neutralSample());
    expect(slow.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp']) })).run).toBe(false);
  });

  it('keeps sprint latched when steering diagonally with another direction key', () => {
    const input = new InputSystem();
    input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0);
    input.sample(neutralSample({ released: new Set(['KeyW']) }), 60);
    expect(input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 120).run).toBe(true);

    // Add D while still holding W -> stays sprinting.
    const diag = input.sample(neutralSample({ pressed: new Set(['KeyD']), held: new Set(['KeyW', 'KeyD']) }), 300);
    expect(diag.moveX).toBe(1);
    expect(diag.moveZ).toBe(1);
    expect(diag.run).toBe(true);

    // Release D -> still holding W -> still sprinting.
    expect(input.sample(neutralSample({ released: new Set(['KeyD']), held: new Set(['KeyW']) }), 500).run).toBe(true);

    // Release W -> sprint ends.
    expect(input.sample(neutralSample({ released: new Set(['KeyW']) }), 600).run).toBe(false);
  });

  it('does NOT trigger run when double-tapping different keys or interrupted cadence', () => {
    const input = new InputSystem();
    expect(input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0).run).toBe(false);
    expect(input.sample(neutralSample({ released: new Set(['KeyW']) }), 50).run).toBe(false);
    expect(input.sample(neutralSample({ pressed: new Set(['KeyD']), held: new Set(['KeyD']) }), 100).run).toBe(false);
    expect(input.sample(neutralSample({ released: new Set(['KeyD']) }), 140).run).toBe(false);
    // W-D-W within 280 ms must not trigger W sprint because D broke the cadence.
    expect(input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 190).run).toBe(false);

    // KeyW then ArrowUp are distinct keys.
    const cross = new InputSystem();
    cross.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0);
    cross.sample(neutralSample({ released: new Set(['KeyW']) }), 50);
    expect(cross.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp']) }), 120).run).toBe(false);
  });

  it('still forces run immediately when holding Shift', () => {
    const input = new InputSystem();
    const actions = input.sample(
      neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW', 'ShiftLeft']) }),
      0
    );
    expect(actions.run).toBe(true);
    expect(actions.moveZ).toBe(1);
  });

  it('clears prone on double-tap sprint and refuses to sprint while crouched', () => {
    const input = new InputSystem();
    // Enter prone.
    expect(input.sample(neutralSample({ pressed: new Set(['KeyZ']), held: new Set(['KeyZ']) }), 0).prone).toBe(true);
    // Double-tap W -> run: true, prone cleared.
    input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 50);
    input.sample(neutralSample({ released: new Set(['KeyW']) }), 100);
    const sprint = input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 160);
    expect(sprint.run).toBe(true);
    expect(sprint.prone).toBe(false);

    // Crouching mid-sprint clears the double-tap latch and prevents sprint.
    const crouched = input.sample(neutralSample({ held: new Set(['KeyW', 'KeyC']) }), 220);
    expect(crouched.crouch).toBe(true);
    expect(crouched.run).toBe(false);

    // Standing back up does not surprise-burst back into sprint.
    const stood = input.sample(neutralSample({ released: new Set(['KeyC']), held: new Set(['KeyW']) }), 300);
    expect(stood.crouch).toBe(false);
    expect(stood.run).toBe(false);

    // Double-tapping while crouched never triggers run.
    input.sample(neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp', 'KeyC']) }), 1000);
    input.sample(neutralSample({ released: new Set(['ArrowUp']), held: new Set(['KeyC']) }), 1060);
    const crouchedTap = input.sample(
      neutralSample({ pressed: new Set(['ArrowUp']), held: new Set(['ArrowUp', 'KeyC']) }),
      1120
    );
    expect(crouchedTap.run).toBe(false);
  });

  it('resets double-tap latch and pending tap on context switch and clearSnapshot()', () => {
    const input = new InputSystem();
    // Latch sprint.
    input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 0);
    input.sample(neutralSample({ released: new Set(['KeyW']) }), 60);
    expect(input.sample(neutralSample({ pressed: new Set(['KeyW']), held: new Set(['KeyW']) }), 120).run).toBe(true);

    // Context change clears latch even if KeyW stays held.
    input.setContext('Manipulation');
    expect(input.sample(neutralSample({ held: new Set(['KeyW']) }), 160).run).toBe(false);

    // Pending first tap does not carry across clearSnapshot().
    input.setContext('Exploration');
    input.sample(neutralSample({ pressed: new Set(['ArrowLeft']), held: new Set(['ArrowLeft']) }), 500);
    input.clearSnapshot();
    expect(
      input.sample(neutralSample({ pressed: new Set(['ArrowLeft']), held: new Set(['ArrowLeft']) }), 580).run
    ).toBe(false);

    // Active latch clears on clearSnapshot().
    input.sample(neutralSample({ pressed: new Set(['KeyD']), held: new Set(['KeyD']) }), 1000);
    input.sample(neutralSample({ released: new Set(['KeyD']) }), 1060);
    expect(input.sample(neutralSample({ pressed: new Set(['KeyD']), held: new Set(['KeyD']) }), 1120).run).toBe(true);
    input.clearSnapshot();
    expect(input.sample(neutralSample({ held: new Set(['KeyD']) }), 1160).run).toBe(false);
  });
});

describe('PlayerController — v3.0.0 walking feel & directional sprint', () => {
  const DT = 1 / 30;
  const NEUTRAL: PlayerStepInput = {
    moveX: 0,
    moveZ: 0,
    run: false,
    cameraYaw: 0,
    jump: false,
    crouch: false
  };

  it('reaches runSpeed when sprinting in any direction (including ArrowDown / KeyS)', () => {
    for (const [mx, mz] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const pc = new PlayerController(new FlatPhysics(), vec3());
      let s = pc.snapshot();
      for (let i = 0; i < 60; i += 1) s = pc.step(DT, { ...NEUTRAL, moveX: mx, moveZ: mz, run: true });
      expect(Math.hypot(s.velocity.x, s.velocity.z)).toBeCloseTo(DEFAULT_PLAYER_TUNING.runSpeed, 3);
    }
  });

  it('has a smooth monotonic walk speed curve across forward, diagonal, strafe, and back', () => {
    const speedFor = (moveX: number, moveZ: number): number => {
      const pc = new PlayerController(new FlatPhysics(), vec3());
      let s = pc.snapshot();
      for (let i = 0; i < 90; i += 1) s = pc.step(DT, { ...NEUTRAL, moveX, moveZ });
      return Math.hypot(s.velocity.x, s.velocity.z);
    };

    const fwd = speedFor(0, 1);
    const diagFwd = speedFor(1, 1);
    const strafe = speedFor(1, 0);
    const diagBack = speedFor(1, -1);
    const back = speedFor(0, -1);

    expect(fwd).toBeGreaterThan(diagFwd);
    expect(diagFwd).toBeGreaterThan(strafe);
    expect(strafe).toBeGreaterThan(diagBack);
    expect(diagBack).toBeGreaterThan(back);
  });

  it('stops crisply to exact zero without lingering micro-slide drift', () => {
    const pc = new PlayerController(new FlatPhysics(), vec3());
    for (let i = 0; i < 30; i += 1) pc.step(DT, { ...NEUTRAL, moveZ: 1 });
    let s = pc.snapshot();
    for (let i = 0; i < 10; i += 1) s = pc.step(DT, NEUTRAL);
    expect(Math.hypot(s.velocity.x, s.velocity.z)).toBe(0);
  });

  it('turns immediately on reversal instead of stalling through zero velocity', () => {
    const pc = new PlayerController(new FlatPhysics(), vec3());
    for (let i = 0; i < 30; i += 1) pc.step(DT, { ...NEUTRAL, moveZ: 1 });
    const rev1 = pc.step(DT, { ...NEUTRAL, moveZ: -1 });
    expect(Math.abs(rev1.facingYaw)).toBeGreaterThan(0.3);
  });
});
