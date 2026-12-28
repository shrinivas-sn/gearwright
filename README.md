# Gearwright 3.0

A third-person 3D mechanical puzzle game built with TypeScript, Three.js, Sculta 3D, and custom kinematic physics.
The Great Regulator has stopped and every line it drove went cold. Follow the live compass, restore all four wings of the facility, rebuild the Regulator's drive, and watch the works wake.

**Live Game:** https://shrinivas-sn.github.io/gearwright/

## What's New in 3.0.0

- **60 FPS performance & shadow pass overhaul:** on-demand `1024×1024` snapped shadows, instanced wall gauges/valves, zero-upload dust drift, and diff-throttled HUD overlays (**59–200 draws**, **342k–533k tris**, **60.0–61.5 FPS** warmed).
- **CC0 1.0 industrial character & carry-grip fixes:** Mesh2Motion CC0 1.0 `hazmat.glb` (382 KB, 66 bones, 976 tris) with 7 in-place CC0 animation clips (`assets/characters/PROVENANCE.md`), watertight fallback rig shoulders, and automatic torso alignment (`faceYaw`) toward the held part so both arms flank naturally during stationary grabs and strafes.
- **2-type movement, camera framing & HUD polish:** Arrow-key parity alongside `WASD`, `280 ms` double-tap sprint latch, crisper accel/decel, unobstructed front 3/4 Title/Ending orbits around the Great Regulator core, unclipped `1280×720` control bar and compact mouse-capture toast, early GLB preload gate, and machined W3 cage/latch hardware.

## Controls

All core bindings can be remapped inside **Pause (`Esc` / `P`) → Change keys**.

| Action | Default Key / Input |
|---|---|
| Move | `W` `A` `S` `D` / `Arrow` keys |
| Sprint | Double-tap move key or `Shift` (toggle option in Settings) |
| Jump / Vault ledge | `Space` |
| Crouch | `C` (toggle option in Settings) |
| Prone | `Z` (toggle) |
| Free look (360°) | `Alt` (hold) |
| Shoulder swap (L ↔ R) | `V` |
| Tactical lean | `Q` / `E` while aiming (`RMB`) |
| Look | Mouse |
| Grab · use · confirm | `E` |
| Rotate held part | `Q` / `F` |
| Drop held part | `R` |
| Hint card | `H` |
| Draw / holster tool-weapons | `1`–`5` / `X` (`LMB` fire, `RMB` aim, `R` reload) |
| Pause · release mouse | `Esc` or `P` |

## Supported Browsers

- Desktop **Google Chrome** · **Microsoft Edge** · **Mozilla Firefox**

## Backing Up a Save

1. Open **Pause (`Esc` / `P`) → Save code**.
2. Click **Copy save code** and keep the `GW1.` string somewhere safe.
3. To restore, paste it back and click **Load this code** twice to confirm.

## Development & Packaging

```bash
npm install        # Install dependencies
npm run dev        # Start local dev server (http://localhost:5199)
npm run typecheck  # TypeScript strict typecheck
npm test           # Run Vitest suite (129 files, 1,342 tests)
npm run build      # Typecheck and build production bundle to dist/
npm run package    # Build release/gearwright-3.0.0.zip
```

## Notices

See [CREDITS.md](CREDITS.md), [LICENSE](LICENSE), [CHANGELOG.md](CHANGELOG.md), and [DOCS/PLAYTEST.md](DOCS/PLAYTEST.md).
