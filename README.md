# Gearwright

A third-person 3D mechanical puzzle game built with TypeScript, Three.js, and custom kinematic physics.
The Great Regulator has stopped and every line it drove went cold. Restart the three facility lines, rebuild the Regulator's drive, and watch the works wake.

**Live Game:** https://shrinivas-sn.github.io/gearwright/

## How to Play

Look at a dead machine, work out its rule, carry parts into matching sockets, set levers, and watch it run. Every repaired machine stays lit, moving, and audible for the rest of the session.

- **Act 1 — Pressure Gallery** (`P1`, `P2`, `P3`, `BM-1`): mount parts to conduct, reverse direction with an idler, pipe steam, prime and engage.
- **Act 2 — Thermal Line & Great Crucible** (`B1`–`BM-2`, `C1`–`CM-3`): route shared feeds and keep pressure under machine ceilings.
- **Act 3 — Regulator Works** (`W1`–`W3`): gear sizes change rotation speed, stopcock levers isolate lines, turbines convert steam to rotation, and a latched cage can be released by shot (or by hand via Settings, or auto-open with `?guns=0`).
- **Finale — Regulator Drive** (`F1`): bring every mechanic together to wake the Great Regulator and reach the ending.

## Controls

All keyboard bindings can be remapped inside **Pause (`Esc` / `P`) → Change keys**.

| Action | Default Key / Input |
|---|---|
| Move | `W` `A` `S` `D` |
| Run | `Shift` (optional toggle in Settings) |
| Jump | `Space` |
| Crouch | `C` (optional toggle in Settings) |
| Look | Mouse |
| Grab · use · confirm | `E` |
| Rotate held part | `Q` / `F` |
| Drop held part | `R` |
| Hint | `H` |
| Pause · release mouse | `Esc` or `P` |
| Draw / stow tool-weapons | `1`–`5` (`LMB` fire, `RMB` aim, `R` reload) |

## Supported Browsers

- Desktop **Google Chrome**
- Desktop **Microsoft Edge**
- Desktop **Mozilla Firefox**

## Backing Up a Save

Progress saves automatically in browser storage. To move or back up progress:

1. Open **Pause (`Esc` / `P`) → Save code**.
2. Click **Copy save code** and store the `GW1.` code somewhere safe.
3. To restore, paste the code into the box and click **Load this code** twice to confirm.

## Development

```bash
npm install        # Install dependencies
npm run dev        # Start local development server (http://localhost:5199)
npm run typecheck  # TypeScript strict typecheck
npm test           # Run Vitest unit and DOM test suites
npm run build      # Typecheck and build production bundle to dist/
npm run package    # Build and package release/gearwright-<version>.zip
```

## Browser Verification Harness

The committed CDP harness runs headless Chrome scenarios against the game:

```bash
npm run check:browser -- <scenario>
```

Key scenarios: `boot`, `title`, `focus`, `perf`, `hold`, `dock`, `bm1`, `b2audit`, `crucible`, `forge`, `decoy`, `guns`, `arms`, `branch`.
Pass `--production` to run against the built `dist/` bundle.

## Notices

See [CREDITS.md](CREDITS.md) and [LICENSE](LICENSE). Playtest notes live in [DOCS/PLAYTEST.md](DOCS/PLAYTEST.md).
