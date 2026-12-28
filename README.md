# Gearwright 2.0

A third-person 3D mechanical puzzle game built with TypeScript, Three.js, Sculta 3D, and custom kinematic physics.
The Great Regulator has stopped and every line it drove went cold. Follow the live compass, restore all four wings of the facility, rebuild the Regulator's drive, and watch the works wake.

**Live Game:** https://shrinivas-sn.github.io/gearwright/

## What's New in 2.0.0

- **PUBG PC-grade movement & camera feel:** weighted inertia with counter-strafe damping, directional speed ratios, **Prone** stance (`Z`), contextual **Vault / Mantle** (`Space` on low ledges), decoupled **Free Look** (`Alt` hold) with spring-back, **Shoulder Swap** (`V`), **Tactical Lean** (`Q`/`E` while aiming down sights), **Holster** (`X`), sprint FOV boost, breathing sway, landing dip, and stride-driven synthesised **footstep / landing / vault / stance audio**.
- **Built-in guidance & clear goal:** top-center **Compass Bar** with live objective waypoint & distance, pulsing **3D world beacon** above the active target, **Mission Progress Tracker** (`X / 16` across Acts 1–3 & Finale), progressive **Field Guide Hint Card** (`H`), **Act / Shift Banners**, and bottom-left **Stance Pill**.
- **44 Sculta 3D models:** added bespoke `gear_small`, `gear_large`, `gear_idler`, `valve_shutoff`, and `stopcock_lever` silhouettes; upgraded **Act 3 (`W1`–`W3`) and Finale (`F1`)** to full Sculta world models; added ambient floating dust motes.
- **Cinematic Start & Ending:** sweeping orbit camera around the Great Regulator on both screens, 4-Act Mission Roadmap on the Title Screen, and Restoration Rank (`MASTER` / `SENIOR` / `SHIFT GEARWRIGHT`) on the Ending Screen.

## Controls

All core bindings can be remapped inside **Pause (`Esc` / `P`) → Change keys**.

| Action | Default Key / Input |
|---|---|
| Move | `W` `A` `S` `D` |
| Sprint | `Shift` (toggle option in Settings) |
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
npm test           # Run Vitest suite (126 files, 1,310 tests)
npm run build      # Typecheck and build production bundle to dist/
npm run package    # Build release/gearwright-2.0.0.zip
```

## Notices

See [CREDITS.md](CREDITS.md), [LICENSE](LICENSE), [CHANGELOG.md](CHANGELOG.md), and [DOCS/PLAYTEST.md](DOCS/PLAYTEST.md).
