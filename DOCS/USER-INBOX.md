# Gearwright — User Inbox (Async Doubts & Requests)

Write questions or feature requests via the dashboard (`npm run dashboard` -> `http://127.0.0.1:4177`).
The 5-hour scheduled runner reads `OPEN` items at the start of each cycle, answers them here, and weaves requests into the next build without interrupting running work.

---

## [2026-12-19 06:35:53] ANSWERED
what are you doing now

### Reply
Running an unattended improvement cycle in `E:\gearwright` on top of `v0.1.1`. Audited `DOCS/STATUS.md`, `src/`, and `scripts/browser-check.mjs`; this cycle closes the Branch C decoy-coverage gap (`Next up #4`) by adding logic/boundary tests for `shutoff-c3` and `shutoff-cm3` jams (including guarding `scenarioDecoy` coverage) and extending `scripts/browser-check.mjs` so live Chrome `decoy` verifies C3's and CM-3's shut-off valve jams and refusal reason codes end to end.
