# Autonomous 5-hour Gearwright improvement loop runner for Windows Task Scheduler.
# Handles: overlap lock, stale-lock recovery, scoped non-interactive agy --print run,
# web research requirement, strict E:\gearwright boundary, and git commit + tag on green.

$ErrorActionPreference = "Stop"
Set-Location "E:\gearwright"

$lockFile = "E:\gearwright\.tmp-loop.lock"
$logFile  = "E:\gearwright\.tmp-loop.log"

# Prevent overlapping runs (e.g. logon + 5h trigger firing close together)
if (Test-Path $lockFile) {
  $oldPid = (Get-Content $lockFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($oldPid -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
    Add-Content -Path $logFile -Value "`n[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Skipped: previous run (PID $oldPid) still active."
    exit 0
  }
  Remove-Item $lockFile -Force -ErrorAction SilentlyContinue
}
Set-Content -Path $lockFile -Value $PID

try {
  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $logFile -Value "`n=== Loop run started at $timestamp (PID $PID) ==="

  $prompt = @"
You are running an unattended 5-hour scheduled improvement cycle for Gearwright in E:\gearwright.
STRICT BOUNDARIES:
- Work ONLY inside E:\gearwright. NEVER touch ~/.claude or ~/.agents.
- Never guess APIs or behaviour: use web search to verify external tools/Three.js/Sculta syntax before coding, and only report file paths, symbol names, and test outputs you directly observed.

MANDATORY CHECKLIST (complete in order, do not stop or ask the user):
0. Read DOCS/USER-INBOX.md. If any entry is marked OPEN, answer it directly below the entry (`### Reply`) and change `OPEN` to `ANSWERED`, and prioritize any requested fix/feature in this cycle.
1. Read DOCS/STATUS.md and run `git status --short` + `git log -5 --oneline` + `git tag --sort=-v:refname | Select-Object -First 3`.
2. Pick ONE highest-priority unblocked improvement, bugfix, visual 3D upgrade (via `npx -y sculta-3d`), or missing mechanic from DOCS/STATUS.md or a fresh codebase audit.
3. Write a failing test first in `tests/`, then implement cleanly (strict TypeScript, zero `any`).
4. Run ALL verification gates:
   - `npx tsc --noEmit`
   - `npx vitest run --reporter=dot`
   - `npm run build`
   - Relevant `node scripts/browser-check.mjs` scenarios (must report `problems: []`).
5. Only when ALL gates pass with zero errors:
   - Update `DOCS/STATUS.md` (Shipped state, Verification counts, Next up).
   - Stage changes inside E:\gearwright (excluding `.tmp-*` files), commit, and create the next incremental `git tag v0.1.X` (never force-push).
6. Output a concise summary of what shipped, verified test/build results, and the next item queued.
"@

  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  & "C:\Users\Dell\AppData\Local\agy\bin\agy.exe" --mode auto --print-timeout 45m --print $prompt 2>&1 |
    ForEach-Object { if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" } } |
    Out-File -FilePath $logFile -Append -Encoding utf8
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $prevEap
  $endTimestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $logFile -Value "`n=== Loop run finished at $endTimestamp (exit $exitCode) ===" -Encoding UTF8
}
finally {
  Remove-Item $lockFile -Force -ErrorAction SilentlyContinue
}
