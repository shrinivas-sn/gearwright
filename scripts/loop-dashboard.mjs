/**
 * Local Gearwright Auto-Loop Dashboard (zero external dependencies).
 *
 * Serves a live status + log + async doubt/chat inbox UI on http://127.0.0.1:4177
 * reading DOCS/STATUS.md, DOCS/USER-INBOX.md, .tmp-loop.log, and git state.
 */

import http from 'node:http';
import { execSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const PORT = Number(process.env.DASHBOARD_PORT ?? 4177);
const STATUS_FILE = join(ROOT, 'DOCS', 'STATUS.md');
const INBOX_FILE = join(ROOT, 'DOCS', 'USER-INBOX.md');
const LOG_FILE = join(ROOT, '.tmp-loop.log');
const LOCK_FILE = join(ROOT, '.tmp-loop.lock');

function safeExec(cmd) {
  try {
    return execSync(cmd, { cwd: ROOT, encoding: 'utf8', timeout: 4000 }).trim();
  } catch {
    return '';
  }
}

function readSafe(filePath, fallback = '') {
  try {
    return existsSync(filePath) ? readFileSync(filePath, 'utf8') : fallback;
  } catch {
    return fallback;
  }
}

function getState() {
  const statusMd = readSafe(STATUS_FILE, 'DOCS/STATUS.md not found.');
  const inboxMd = readSafe(INBOX_FILE, '');
  const logRaw = readSafe(LOG_FILE, 'No loop runs logged yet.').replace(/\u0000/g, '').replace(/\uFFFD/g, '');
  const logLines = logRaw.split(/\r?\n/);
  const recentLog = logLines.slice(-80).join('\n');
  const majorEvents = logLines
    .filter((l) => /=== Loop run|Skipped:|passed|built in|problems:|tag |commit /i.test(l))
    .slice(-25);

  const runningPid = existsSync(LOCK_FILE) ? readSafe(LOCK_FILE).trim() : null;
  const branch = safeExec('git rev-parse --abbrev-ref HEAD') || 'main';
  const commits = safeExec('git log -8 --oneline');
  const tags = safeExec('git tag --sort=-v:refname');
  const taskInfo = safeExec(
    'powershell -NoProfile -Command "$t=Get-ScheduledTask -TaskName GearwrightAutoLoop -ErrorAction SilentlyContinue; $i=Get-ScheduledTaskInfo -TaskName GearwrightAutoLoop -ErrorAction SilentlyContinue; if($t){$t.State.ToString() + \'|\' + ($(if($i.NextRunTime){$i.NextRunTime.ToString(\'o\')}else{\'\'}))}else{\'NotFound|\'}"'
  );
  const [taskStateRaw = 'Unknown', nextRunTime = ''] = taskInfo.split('|');

  const points = [];
  for (const line of statusMd.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('- **') && points.length < 5) {
      points.push(trimmed.replace(/^- /, '').replace(/\*\*/g, ''));
    }
  }

  return {
    now: new Date().toISOString(),
    taskState: taskStateRaw || 'Unknown',
    nextRunTime: nextRunTime.trim(),
    runningPid,
    branch,
    commits: commits ? commits.split(/\r?\n/) : [],
    tags: tags ? tags.split(/\r?\n/).slice(0, 8) : [],
    statusPoints: points,
    recentLog,
    statusMd,
    inboxMd
  };
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Gearwright — Loop Monitor</title>
<style>
  :root {
    --bg: #f6f7f9;
    --surface: #ffffff;
    --border: #dfe3e8;
    --text: #181c20;
    --muted: #5c6570;
    --accent: #1d4ed8;
    --ok-bg: #ecfdf5;
    --ok-fg: #065f46;
    --warn-bg: #fffbeb;
    --warn-fg: #92400e;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: var(--bg); color: var(--text); line-height: 1.45; }
  .topbar { background: var(--surface); border-bottom: 1px solid var(--border); padding: 12px 20px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  .brand { font-weight: 700; font-size: 1rem; color: var(--text); }
  .nav { display: flex; gap: 6px; flex-wrap: wrap; }
  .nav button { background: transparent; color: var(--muted); border: 1px solid transparent; padding: 6px 12px; border-radius: 6px; font-size: 0.875rem; font-weight: 500; cursor: pointer; }
  .nav button:hover { background: var(--bg); color: var(--text); }
  .nav button.active { background: var(--bg); color: var(--text); border-color: var(--border); font-weight: 600; }
  .status-pills { display: flex; gap: 8px; align-items: center; font-size: 0.8rem; }
  .pill { padding: 3px 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg); color: var(--muted); }
  .pill.ok { background: var(--ok-bg); color: var(--ok-fg); border-color: #a7f3d0; }
  .pill.busy { background: var(--warn-bg); color: var(--warn-fg); border-color: #fde68a; }
  main { max-width: 1040px; margin: 20px auto; padding: 0 16px; }
  .tab { display: none; }
  .tab.active { display: block; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; margin-bottom: 16px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  .card h2 { margin: 0 0 6px 0; font-size: 0.95rem; font-weight: 600; color: var(--text); }
  .sub { margin: 0 0 12px 0; font-size: 0.82rem; color: var(--muted); }
  .stat { font-size: 1.35rem; font-weight: 700; margin: 4px 0; }
  ul.clean { margin: 0; padding-left: 18px; font-size: 0.875rem; }
  ul.clean li { margin-bottom: 4px; }
  pre { margin: 0; background: #f9fafb; border: 1px solid var(--border); border-radius: 6px; padding: 12px; font-size: 0.8rem; overflow: auto; max-height: 440px; white-space: pre-wrap; word-break: break-word; color: #1f2937; }
  form.ask { display: flex; gap: 8px; align-items: flex-start; }
  textarea { flex: 1; background: #ffffff; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; font-family: inherit; font-size: 0.875rem; min-height: 52px; resize: vertical; }
  button.primary { background: var(--accent); color: #ffffff; border: 0; border-radius: 6px; padding: 9px 16px; font-size: 0.875rem; font-weight: 600; cursor: pointer; }
  button.primary:hover { opacity: 0.92; }
  .qa-item { border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; margin-top: 10px; background: #fafbfc; }
  details.qa-item summary { cursor: pointer; list-style: none; }
  details.qa-item summary::-webkit-details-marker { display: none; }
  details.qa-item .qa-body { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
  .qa-preview { color: var(--muted); font-size: 0.82rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 520px; }
  .qa-meta { font-size: 0.78rem; color: var(--muted); margin-bottom: 4px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .qa-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .btn-del { background: transparent; border: 1px solid var(--border); color: var(--muted); border-radius: 5px; padding: 2px 8px; font-size: 0.74rem; cursor: pointer; }
  .btn-del:hover { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
  .qa-body { font-size: 0.875rem; white-space: pre-wrap; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">Gearwright · Auto-Loop</div>
    <nav class="nav" aria-label="Dashboard sections">
      <button type="button" class="active" data-tab="overview">Overview</button>
      <button type="button" data-tab="inbox">Ask / Inbox</button>
      <button type="button" data-tab="logs">Logs &amp; Git</button>
      <button type="button" data-tab="status">Project Status</button>
    </nav>
    <div class="status-pills" id="badges"><span class="pill">Loading…</span></div>
  </div>

  <main>
    <section id="tab-overview" class="tab active">
      <div class="card">
        <div class="grid" style="margin-bottom:0">
          <div>
            <div class="sub" style="margin-bottom:2px">Runner &amp; Next Run</div>
            <div style="font-weight:600" id="ov-task">—</div>
            <div class="sub" style="margin:0" id="ov-next">—</div>
          </div>
          <div>
            <div class="sub" style="margin-bottom:2px">Branch &amp; Tag</div>
            <div style="font-weight:600" id="ov-branch">—</div>
            <div class="sub" style="margin:0" id="ov-tag">—</div>
          </div>
          <div>
            <div class="sub" style="margin-bottom:2px">Last Commit</div>
            <div style="font-size:0.875rem;font-weight:500" id="ov-commit">—</div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>Ask a Doubt or Queue a Request</h2>
        <p class="sub">Saved safely to DOCS/USER-INBOX.md — the next scheduled run answers it without interrupting work.</p>
        <form class="ask" id="inbox-form-ov">
          <textarea id="msg-ov" placeholder="Type a question or feature request…"></textarea>
          <button type="submit" class="primary">Send</button>
        </form>
      </div>
    </section>

    <section id="tab-inbox" class="tab">
      <div class="card">
        <h2>Doubt &amp; Request Inbox</h2>
        <p class="sub">Questions stay OPEN until the next run replies and marks them ANSWERED.</p>
        <form class="ask" id="inbox-form">
          <textarea id="msg" placeholder="Ask a question or request a change…"></textarea>
          <button type="submit" class="primary">Send</button>
        </form>
        <div id="inbox-list"></div>
      </div>
    </section>

    <section id="tab-logs" class="tab">
      <div class="card">
        <h2>Recent Commits &amp; Tags</h2>
        <pre id="git"></pre>
      </div>
      <div class="card">
        <h2>Loop Execution Log (.tmp-loop.log)</h2>
        <pre id="log"></pre>
      </div>
    </section>

    <section id="tab-status" class="tab">
      <div class="grid" id="status-cards"></div>
      <details class="card">
        <summary style="cursor:pointer;font-size:0.875rem;color:var(--muted)">Raw DOCS/STATUS.md</summary>
        <pre id="status" style="margin-top:10px"></pre>
      </details>
    </section>
  </main>

<script>
  document.querySelectorAll('.nav button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav button').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  const openedAnswered = new Set();

  async function deleteInbox(header) {
    await fetch('/api/inbox/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ header })
    });
    openedAnswered.delete(header);
    refresh();
  }

  function makeDeleteBtn(header) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-del';
    btn.textContent = 'Delete';
    btn.title = 'Remove from dashboard';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteInbox(header);
    });
    return btn;
  }

  function renderInbox(md) {
    const container = document.getElementById('inbox-list');
    container.innerHTML = '';
    const sections = md.split(/\\n## \\[/).slice(1);
    if (!sections.length) {
      container.innerHTML = '<p class="sub" style="margin-top:12px">No questions or requests yet.</p>';
      return;
    }
    for (const raw of sections.reverse()) {
      const nl = raw.indexOf('\\n');
      const header = nl === -1 ? raw : raw.slice(0, nl);
      const body = nl === -1 ? '' : raw.slice(nl + 1).trim();
      const isOpen = /\\bOPEN\\b/.test(header);
      const text = document.createElement('div');
      text.className = 'qa-body';
      text.textContent = body;

      if (isOpen) {
        const item = document.createElement('div');
        item.className = 'qa-item';
        const meta = document.createElement('div');
        meta.className = 'qa-meta';
        const left = document.createElement('span');
        left.textContent = header.replace(']', ' · ');
        const right = document.createElement('span');
        right.className = 'qa-actions';
        const badge = document.createElement('span');
        badge.className = 'pill busy';
        badge.textContent = 'OPEN';
        right.append(badge, makeDeleteBtn(header));
        meta.append(left, right);
        item.append(meta, text);
        container.appendChild(item);
      } else {
        const item = document.createElement('details');
        item.className = 'qa-item';
        if (openedAnswered.has(header)) item.open = true;
        item.addEventListener('toggle', () => {
          if (item.open) openedAnswered.add(header);
          else openedAnswered.delete(header);
        });
        const firstLine = (body.split('\\n')[0] || '').trim();
        const summary = document.createElement('summary');
        summary.className = 'qa-meta';
        summary.style.marginBottom = '0';
        const left = document.createElement('span');
        left.style.display = 'flex';
        left.style.gap = '8px';
        left.style.alignItems = 'center';
        left.style.minWidth = '0';
        const stamp = document.createElement('span');
        stamp.textContent = header.replace(']', ' · ');
        const preview = document.createElement('span');
        preview.className = 'qa-preview';
        preview.textContent = firstLine;
        left.append(stamp, preview);
        const right = document.createElement('span');
        right.className = 'qa-actions';
        const badge = document.createElement('span');
        badge.className = 'pill ok';
        badge.textContent = 'ANSWERED ▾';
        right.append(badge, makeDeleteBtn(header));
        summary.append(left, right);
        item.append(summary, text);
        container.appendChild(item);
      }
    }
  }

  const istFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
  function formatIST(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : istFmt.format(d) + ' IST';
  }

  function renderStatusCards(points) {
    const host = document.getElementById('status-cards');
    host.innerHTML = '';
    if (!points || !points.length) {
      host.innerHTML = '<div class="card"><p class="sub">No recent status points found.</p></div>';
      return;
    }
    points.slice(0, 5).forEach((pt, idx) => {
      const colonIdx = pt.indexOf(':');
      const dashIdx = pt.indexOf('—');
      const splitAt = colonIdx > 0 && (dashIdx === -1 || colonIdx < dashIdx) ? colonIdx : dashIdx;
      const title = splitAt > 0 ? pt.slice(0, splitAt).trim() : 'Update ' + (idx + 1);
      const body = splitAt > 0 ? pt.slice(splitAt + 1).trim() : pt;
      const card = document.createElement('div');
      card.className = 'card';
      card.style.marginBottom = '0';
      const h = document.createElement('h2');
      h.textContent = (idx + 1) + '. ' + title;
      const p = document.createElement('p');
      p.className = 'sub';
      p.style.marginBottom = '0';
      p.style.color = 'var(--text)';
      p.textContent = body;
      card.append(h, p);
      host.appendChild(card);
    });
  }

  async function refresh() {
    const res = await fetch('/api/state');
    const s = await res.json();
    const badges = document.getElementById('badges');
    const runBadge = s.runningPid ? '<span class="pill busy">Running (PID ' + s.runningPid + ')</span>' : '<span class="pill ok">Idle</span>';
    badges.innerHTML = '<span class="pill ok">Task: ' + s.taskState + '</span> ' + runBadge + ' <span class="pill">' + formatIST(s.now) + '</span>';

    document.getElementById('ov-task').textContent = s.taskState + (s.runningPid ? ' · Running PID ' + s.runningPid : ' · Idle');
    document.getElementById('ov-next').textContent = s.nextRunTime ? 'Next: ' + formatIST(s.nextRunTime) : 'Next: on logon / 5h interval';
    document.getElementById('ov-branch').textContent = s.branch || 'main';
    document.getElementById('ov-tag').textContent = 'Tag: ' + (s.tags[0] || 'none');
    document.getElementById('ov-commit').textContent = s.commits[0] || 'No commits';

    renderInbox(s.inboxMd || '');
    renderStatusCards(s.statusPoints || []);
    document.getElementById('status').textContent = s.statusMd;
    document.getElementById('log').textContent = s.recentLog;
    document.getElementById('git').textContent = 'Tags: ' + (s.tags.join(', ') || 'none') + '\\n\\n' + s.commits.join('\\n');
  }

  async function sendInbox(inputEl) {
    const text = inputEl.value.trim();
    if (!text) return;
    await fetch('/api/inbox', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
    inputEl.value = '';
    refresh();
  }

  document.getElementById('inbox-form').addEventListener('submit', (e) => { e.preventDefault(); sendInbox(document.getElementById('msg')); });
  document.getElementById('inbox-form-ov').addEventListener('submit', (e) => { e.preventDefault(); sendInbox(document.getElementById('msg-ov')); });
  refresh();
  setInterval(refresh, 10000);
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getState()));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/inbox/delete') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const targetHeader = String(parsed.header ?? '').trim();
        if (!targetHeader) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Missing header' }));
          return;
        }
        const md = readSafe(INBOX_FILE, '');
        const parts = md.split(/\r?\n## \[/);
        const preamble = parts[0] ?? '';
        const kept = parts.slice(1).filter((sec) => {
          const nl = sec.search(/\r?\n/);
          const h = (nl === -1 ? sec : sec.slice(0, nl)).trim();
          return h !== targetHeader;
        });
        const nextMd = kept.length ? preamble + '\n## [' + kept.join('\n## [') : preamble.trimEnd() + '\n';
        writeFileSync(INBOX_FILE, nextMd, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/inbox') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const msg = String(parsed.message ?? '').trim();
        if (!msg) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Empty message' }));
          return;
        }
        const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const entry = `\n## [${stamp}] OPEN\n${msg}\n`;
        appendFileSync(INBOX_FILE, entry, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Gearwright loop dashboard listening at http://127.0.0.1:${PORT}`);
});
