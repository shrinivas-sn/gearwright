# Changelog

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
