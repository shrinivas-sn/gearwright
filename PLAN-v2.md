# PLAN-v2 — Gearwright 2.0.0 Master Plan

**Written 28/12/2026.** Target release: **v2.0.0**.
**Goal:** Transform Gearwright from a basic prototype-feeling puzzle game into a polished, atmospheric, self-guided 3D mechanical game with PUBG PC-grade third-person movement & camera feel, unmistakable 3D models across every act (including Act 3 & Finale), a live objective compass + 3D waypoint beacon + progressive Hint Card, and cinematic Start/Ending screens — with zero regression to existing tests or the 300 draw-call perf gate.

## Research Summary (Open-Source TPP Controllers)
- **`swift502/Sketchbook` (Three.js):** decoupled orbit camera with wall-collision spring arm, movement-state smoothing, velocity-driven tilt, and free-look separation.
- **`pmndrs/ecctrl`:** spring-damped third-person follow, smooth stance/eye height lerp, landing impact compression, and lateral shoulder offset interpolation.
- **PUBG PC Movement Feel:** weighted accel/decel inertia with crisp counter-strafe damping, directional speed ratios (fwd 1.0× / strafe 0.85× / back 0.72×), tactical sprint FOV kick, crouch (`C`) + prone (`Z`) stances, contextual vault/mantle (`Space`), decoupled free-look (`Alt` hold) with spring-back, shoulder swap (`V`), tactical lean (`Q`/`E` while ADS, `Q` while exploring empty-handed), holster toggle (`X`), landing recovery dip, breathing sway, and stride-driven footsteps.

## Conflict-Free Controls (v2.0.0)
| Action | Key / Input |
|---|---|
| Move | `W` `A` `S` `D` |
| Sprint | `Shift` |
| Jump / Vault ledge | `Space` |
| Crouch | `C` |
| Prone | `Z` (toggle) |
| Free look (360°) | `Alt` (hold) |
| Shoulder swap (L ↔ R) | `V` |
| Tactical lean | `Q` / `E` while aiming (`RMB`) |
| Grab · use · confirm | `E` |
| Rotate held part | `Q` / `F` |
| Drop held part | `R` |
| Hint card | `H` |
| Draw / holster weapon | `1`–`5` / `X` |
| Pause | `Esc` or `P` |

## Phases
- **Phase 1 — PUBG PC Locomotion & Camera Feel:** Inertia & directional speeds, prone stance (`Z`), contextual vault/mantle (`Space`), landing dip, free-look (`Alt`), shoulder swap (`V`), tactical lean (`Q`/`E` ADS), camera roll/FOV kick/breathing sway/stance lerp/orbit mode, holster (`X`), updated `CharacterUpdate` stance/lean/prone/vault animation on GLTF + procedural rigs, and stride-driven footstep + movement audio.
- **Phase 2 — Guidance, Compass, 3D Beacon & Smart Hint Card:** Top-center compass bar with live objective diamond & distance, pulsing 3D world beacon above tracked target, Act/Goal mission progress tracker (Act 1 / 2 / 3 / Finale, `X / 16`), multi-tier Hint Card (`H`) with visual key badges, act-start/unlock/complete banners, and bottom-left PUBG-style stance indicator pill.
- **Phase 3 — New Sculta 3D Models & Environmental Upgrade:** Author 6 new Sculta models (`gear_small`, `gear_large`, `gear_idler`, `valve_shutoff`, `stopcock_lever`, `workbench_tray`), wire distinct silhouettes per part variant, upgrade Act 3 (`W1`, `W2`, `W3`) and Finale (`F1`) to full Sculta world models, add ambient dust motes (`THREE.Points`, 1 draw call) and Regulator progress halo rings.
- **Phase 4 — Cinematic Title Screen & Celebratory Ending:** Sweeping orbit camera around the Great Regulator on Title and Ending screens, bold industrial title layout with Act Roadmap and key badges, celebratory Ending Facility Report with rank badge and per-act breakdown.
- **Phase 5 — Full Verification, Perf Gate & Release `v2.0.0`:** Run `tsc --noEmit`, full `vitest run`, `npm run package` (`release/gearwright-2.0.0.zip`), all 14 browser scenarios (`problems: []`), update `CHANGELOG.md`, `README.md`, `DOCS/STATUS.md`, archive plan, commit, and tag `v2.0.0`.

## Hard Guardrails
- Never touch anything outside `E:\gearwright`.
- Never touch `.claude`, modify `.agents`, or touch pre-existing uncommitted files (`scripts/auto-loop.ps1`, `DOCS/USER-INBOX.md`, `scripts/models/wall_breaker_panel.sculta`, `assets/models/wall_breaker_panel.glb`).
- Zero new runtime dependencies (`three` only).
- All 8 `perf` views stay under **300 draw calls** and **1,000,000 triangles**.
- Strict layer boundaries (`core` → `game-state` → `ports` ← `gameplay`/`presentation`/`adapters`).
