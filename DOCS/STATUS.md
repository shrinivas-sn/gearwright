# Project Status — Gearwright

**Branch:** `main` | **Date:** 2026-12-29 | **Phase:** `v5.4.0` WIP checkpoint (unreleased, on top of `v5.3.0`)
**Worktree:** `E:\gearwright` · **Status:** `DOCS/STATUS.md` (index `DOCS/README.md`)
**Live:** https://shrinivas-sn.github.io/gearwright/ · **Repository:** https://github.com/shrinivas-sn/gearwright

## Shipped / Checkpointed State

- **`v5.4.0` WIP (this session, uncommitted/checkpointed on `main`):**
  - **Heavy-lag fix (`three-renderer.ts`, `room-geometry.ts`):** sector-aware `InstancedMesh` culling (`0` extra draws; skips non-visible rooms' non-shadow world models, `wall-gauge-clusters`, `wall-valve-stations` using open door states); `KEY_SHADOW_DYNAMIC_REFRESH_MS` `50→100 ms` (`DEGRADED` `66→160 ms`); WebGL `powerPreference: 'high-performance'`; faster adaptive DPR fallback (`45`/`90` frames).
  - **`finale-south` draw trim (`destructible-fx.ts`):** conservative horizontal ray-vs-doorway wall occlusion culling (`z=8.25`, `z=20.5`) using true horizontal radius `hr` for intact destructibles and scorch decals.
  - **Knife contrast/scale (`gltf-character.ts`):** single vertex-colored `72`-tri mesh (`#262b30` grip, `#59626c` pommel, `#9c8658` guard, `#c2d0de` blade, `#f0f6fc` edge, `#e2ecf7` swedge, `metalness: 0.56`, `castShadow/receiveShadow: false`).
  - **Door alignment & plinth clearance (`v4-mission-controller.ts`, `v4-runtime.ts`):** `branch-a` `z: 8.2→8.25`, `branch-b/c` `z: 19.8→19.55`; `s3-vault` `(18.2, 27.6)` and `extraction` `(22.0, 28.6)` clear of plinths/headers; boundary door frames scaled `3.2/2.92` on Y to close `0.28 m` lintel gap.
  - **Tests (`destructible-fx.test.ts`, `v4-mission-controller.test.ts`):** occlusion vs open-doorway sightlines and door-anchor/plinth clearance tests.
- **Retained from `v5.3.0` (`f957f21`):** destructibles/chain blasts/VFX, `KeyT` scopes, `KeyM` mags, `KeyK` knife, upgraded Web Audio, CC0 `operator.glb`, smooth clip cross-fades, `KeyX` holster.
- **Pre-existing untouched files (left uncommitted):** `DOCS/USER-INBOX.md`, `scripts/auto-loop.ps1`.

## Last Recorded Verification (`v5.4.0` WIP)

- `npm run typecheck`: exit `0` · `npx vitest run --reporter=dot`: **`144/144` (`1,458/1,458` tests)** · `npm run build`: exit `0` (`7.79s`).
- `scripts/browser-check.mjs --production` (`boot`, `title`, `arms`, `hold`, `guns`, `perf`): **6/6 `problems: []`**.
- **`perf` (before → after):** `hall` `38.9→61.1 fps` (`p95 83.1→16.8 ms`, `−22%` tris), `thermal` `505k→284k` tris (`−44%`, `182→177` draws), `crucible` `539k→277k` tris (`−49%`, `p95 33.4→16.9 ms`, `52.0→56.8 fps`), `finale-south` `241→236` draws (`566k→431k` tris, `p95 16.8 ms`), `gallery`/`works-north`/`works-south`/`finale-north` `60.0–61.5 fps` (`p95 ≤ 17.0 ms`). Note: cold-boot DPR fell to `1.0` (`sustained 31.4 ms`).
- **Not yet checked:** human visual check in real browser for lag feel, knife blade look, and aligned doors.

## Open / Optional

- If real-browser lag remains: lower GLB tris (`power_trunk`, `machine_plinth`, `pressure_outlet`, `wall_gauge_cluster`) or add a low-detail toggle (no `bumpMap`/PMREM).
- Optional legacy v3 pruning — **ask owner before pruning**.

## Next up (start here)

1. Owner check in real browser (lag feel, knife blade contrast, door/lintel alignment); then decide whether to optimize further, prune legacy v3, or bump/release `v5.4.0`.
2. Keep `DOCS/USER-INBOX.md` and `scripts/auto-loop.ps1` uncommitted and untouched.
