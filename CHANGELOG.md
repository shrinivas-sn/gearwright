# Changelog

## 5.6.0 — Physics Feel Pass (2027-01-01)

- Surface friction: static colliders can declare a walkable `surface` (`metal`/`concrete`/`grate`/`slick`). Physics support queries report `groundSurface`; `PlayerController` scales grounded acceleration/deceleration response per surface. Steam Works floor is `grate` (slightly longer slide), Crucible floor is `concrete` (crisper stop); untagged floors keep the exact prior feel.
- Carry mass & inertia: held rotation speed and hold-follow responsiveness scale by `massClass` (`light` snappier, `heavy` slower to turn and follow, `standard` unchanged).
- Bounded drop settle: hard landings give one small deterministic bounce (restitution `0.18`, impact threshold `1.6 m/s`) before settling exactly at the rest height.
- Verified: typecheck clean, `146/146` test files (`1565/1565` tests), build clean.

## 5.5.0 — Browser Load Efficiency (2027-01-01)

- Deferred off-sector v4 GLB fetches: `V4Runtime` requests only visible sectors at boot (hub + open gallery), prefetches the adjacent sector within `3.5 m` of its boundary door, and idle-prefetches remaining sectors `4 s` after boot. Entering a sector loads its assets immediately.
- Removed the `gltf-character.ts` static + dynamic import chunk warning by importing `WEAPON_MUZZLE_LEAD` / `weaponGripSpecOf` from the adapter re-export in `v4-assets.ts`; the character loader stays in its own lazy chunk (`86.11 kB`, gzip `24.68 kB`).
- Added the `cold` browser gate: fresh cache-disabled load measures request count, transferred MB, time to first frame and GLB count, and asserts off-sector works/crucible GLBs stay unfetched during boot. Measured `94` requests, `6.23 MB`, `~0.9–1.8 s` TTFF, off-sector none.
- Evaluated KTX2/Basis and lazy loading for `operator.glb`: kept the `1.67 MB` WebP + meshopt asset (KTX2 adds a Basis transcoder path and lossy normal/ORM risk for at most ~1 MB wire saving; preload already runs off the first-frame path).

## 3.0.0 — Workshop Ready (2026-12-28)

- **60 FPS performance & rendering optimization:** switched to on-demand shadow updates (`renderer.shadowMap.autoUpdate = false`), `1024×1024` shadow map (4× fewer texels), 2.0 m snapped player-following shadow camera (0 shadow passes while idle, 33 ms dynamic throttle), zero-upload dust drift, `InstancedMesh` wall gauges/valves (-22 draw calls), static `matrixAutoUpdate = false`, `staged-prop` shadow skip, pooled `seen*` sets, `PowerFlowLayer` early-return, cached `buildPowerSegments`, and diff-throttled HUD overlays (`MissionTracker`, `CompassBar`, `HintCard`, `StancePill`). Verified **59–200/300 draw calls**, **342k–533k/1M triangles**, and **60.0–61.5 FPS** across all 7 warmed `perf` views.
- **CC0 1.0 industrial character & carry-grip alignment:** replaced `sophia.glb` (upstream CC-SA 4.0) with **Mesh2Motion CC0 1.0** `assets/characters/hazmat.glb` (`psx-28-hm.glb` by `elbolilloduro`, 382 KB — 4.6× smaller, 66 bones, 976 tris, 1 embedded PNG texture, sha256 verified in `assets/characters/PROVENANCE.md`) paired with all 7 in-place CC0 animation GLBs (`idle-subtle`, `walk`, `sprint`, `crouch-idle`, `crouch-walk`, `crawl`, `walk-carry`) via lazy `MeshoptDecoder`. Fixed fallback procedural rig (`character-rig.ts`) shoulder bone pivots for watertight shoulders/sleeves in idle and forward carry poses. Fixed carry-pose off-axis arm twist by adding `faceYaw` support to `PlayerController` and aligning the torso smoothly to `cameraYaw` while holding a part (`PhaseWorld.step`).
- **Preload gate & camera framing:** started lazy `preloadGltfCharacter` immediately at boot to overlap GLB + 7 clip downloads with scene setup (zero duplicate fetch), raised `#boot-status` safety timeout from `4 s` to `20 s` with change-only `'loading character…'` feedback and 0-frame dismissal on ready. Added optional `startAngle` to `CameraRig.setOrbitMode` and repositioned Title/Ending orbits to elevated SW/SE front 3/4 views (`eye.y = 5.3–5.4 m`, clearing all `4.0 m` walls, `3.88 m` cable bridges, `4.87 m` trusses, and `4.97 m` purlins) so the Great Regulator gyroscope crowns both screens cleanly.
- **Movement feel, controls & UI polish:** built-in Arrow-key parity alongside `WASD` in Exploration & Manipulation, deterministic `280 ms` double-tap same-key sprint latch (`Shift` still forces sprint), crisper walk acceleration/deceleration (`0.062`/`0.048`), zero-drift stop snap, deduplicated 3-step `HintCard` above `.gw-hud-hint`, `.gw-banner` at `top: 102px`, fixed `.gw-hud-entry` truncation at `1280×720` (`scrollWidth = clientWidth`), fixed right-edge clipping on compact mouse-capture toasts, updated v3.0.0 controls/title/onboarding copy, and upgraded W3 cage + machined-metal latch hardware.
- **Verification:** `tsc --noEmit` 0 errors, **129/129 Vitest files (1,342/1,342 tests passed)**, **12/12 `scripts/browser-check.mjs` scenarios `problems: []`** (`boot --production`, `title --production`, `perf`, `arms`, `hold`, `focus`, `guns --production`, `bm1`, `crucible`, `dock`, `decoy`, `forge`), visual sign-off across all title/spawn/movement/carry/W1–W3/F1/fallback screenshots.

## 2.0.0 — Vanguard Works (2026-12-28)

- **PUBG PC-grade character controller & camera feel:** weighted directional inertia with counter-strafe foot-plant damping, directional speed ratios (forward 1.0× / strafe 0.85× / backpedal 0.72×), toggle **Prone** stance (`Z`), contextual **Vault / Mantle** (`Space` on low ledges 0.42–1.35 m), decoupled **Free Look** (`Alt` hold) with spring-back, **Shoulder Swap** (`V`), **Tactical Lean** (`Q`/`E` while aiming down sights, with lateral offset & camera roll), **Holster toggle** (`X`), sprint FOV boost (`+5°`), breathing sway, smooth stance/eye height interpolation, landing recovery compression dip, and stride-driven synthesised **footsteps / landing / vault / stance audio**.
- **Guidance, compass, waypoint beacon & smart hints:** live top-center **Compass Bar** with objective waypoint diamond & distance (`m`), pulsing **3D world beacon** above the active target (needed part, matching socket, machine controls, or Great Regulator), compact **Mission Progress Tracker** (`X / 16` across Acts 1–3 & Finale), progressive **Field Guide Hint Card** (`H`) with act/tier/goal/key badges, non-blocking **Act / Shift Banners**, and bottom-left PUBG-style **Stance Pill**.
- **New Sculta 3D models & Act 3 / Finale visual overhaul:** authored 5 new watertight Sculta 3D models (`gear_small.glb` 10-tooth brass pinion, `gear_large.glb` 18-tooth spoked flywheel, `gear_idler.glb` copper reversing double-collar idler, `valve_shutoff.glb` capped crimson gate decoy, `stopcock_lever.glb` slotted-quadrant floor lever pedestal). Wired distinct silhouettes & idle tints per carryable variant, upgraded **Act 3 (`W1`–`W3`) and Finale (`F1`)** to full Sculta world models (`boiler-vessel`, `valve-manifold`, `pressure-outlet`, `drive-shaft`, `machine-plinth`, `stopcock-lever`), and added ambient floating workshop dust motes (`THREE.Points`, 1 draw call).
- **Cinematic Start & Celebratory Ending:** sweeping **orbit camera** around the Great Regulator on both the Title Screen and Ending Screen, redesigned Title Screen with **4-Act Mission Roadmap** and key badges, and upgraded Ending Screen with **Restoration Rank** (`MASTER` / `SENIOR` / `SHIFT GEARWRIGHT`) and act completion checkmarks.

## 1.0.0 — Whole (2026-12-28)

- Added the finale puzzle **F1 Regulator Drive** uniting gear sizes, stopcocks, turbine, and ceiling rules, with the Great Regulator awakening on completion.
- Added the ending screen (completion time and hint count), premise/act story messages, and three first-minute onboarding prompts.
- Settings: field of view (50°–90°), reduced motion, interface scale (100%–200%), separate effects/ambience volumes, crouch/run toggles, rebindable keys (`P` also pauses), and optional hand-release for latches.
- Progress safety: portable `GW1.` save-code export/import in the pause menu (with two-click confirm), WebGL context-loss save + clickable reload screen, and one-shot `vite:preloadError` chunk recovery.
- Performance: disabled shadows on structural/trim world models, instanced repeated world models (`InstancedMesh`), and switched the key light shadow camera to follow the player ±12 m — every perf view passes under 300 draw calls (86–244 draw calls, 377k–613k triangles).
- Packaging & notices: added `CREDITS.md` (three.js MIT, Mixamo provenance, Sculta 3D), `LICENSE`, visible version footer on the pause menu, `scripts/package-release.mjs` (`npm run package`), updated `README.md`, and `DOCS/PLAYTEST.md`.
- Note: external 5-player playtesting (`DOCS/PLAYTEST.md`), human eye/ear sign-off, commercial Mixamo licence review, and publishing (`git push`) remain pending owner action.

## 0.3.0 — Deeper (2026-12-23)

- Gear sizes change speed: small gears double rotation speed (`2×`), large gears halve it (`0.5×`).
- Pullable levers open and close gated steam lines (`SwitchBoard`), saved across reloads.
- Turbines convert incoming steam pressure into clockwise rotation (`1×` and `0.5×` drive turbine).
- Shots can release closed puzzle latches; with `?guns=0`, latched cages start open.
- Added Act 3 **Regulator Works** (`branch-d`, unlocks after B and C): **W1 Gear Train**, **W2 Stopcocks**, and **W3 Turbine** (with a shot-latched cage over the small gear).
- Machine gauge now shows exact target values and required spin direction with arrows and words.
- Added a custom Sculta 3D turbine model (`assets/models/turbine.glb`, 25 KB).

## 0.2.0 — Readable (2026-12-23)

- Plain English part names in the HUD (for example, "Gear" instead of `gear-bm2`).
- Objective line now tracks the nearest unfinished puzzle when nothing is focused.
- Live animated power-flow beads move along powered rotation (amber boxes) and pressure (blue spheres) lines.
- Empty sockets show faint ghost shapes of the part they accept instead of wireframe boxes, pulsing when carrying a match.
- Solved machines keep a glowing green lamp lit above the machine and along the front of the Great Regulator plinth.
- Brighter ambient fill, exposure, and fog across all rooms (no new lights added).
- Positional hum and hiss loops for running rotation and steam machines (up to 8 nearest).
- Weapons start holstered; press a slot key to draw, and press the same slot key again to holster.
- Camera hides the player body when pulled in against a wall (below 1.1 m).
- Empty-hand manipulation strip hides when idle, and toast notifications sit below the weapon panel.
- Loose parts that leave the playable area automatically return to their spawn positions.
- New "Recall loose parts" button in the pause menu returns all unmounted parts.
- Unreadable saves are copied aside to a `gearwright:damaged:*` backup key and reported with a warning toast.
- Pinned a 0.1.x save fixture and stabilized slow renderer tests with a 20 s timeout.
