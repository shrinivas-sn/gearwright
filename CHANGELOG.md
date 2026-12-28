# Changelog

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
