import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');
const RELEASE_DIR = path.join(ROOT, 'release');
const MAX_FILES = 1000;
const MAX_BYTES = 500 * 1024 * 1024;

function walkStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = walkStats(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += statSync(full).size;
    }
  }
  return { files, bytes };
}

function main() {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = String(pkg.version || '0.0.0');

  console.log(`[package] building Gearwright ${version}...`);
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });

  const indexHtml = path.join(DIST_DIR, 'index.html');
  if (!existsSync(indexHtml)) {
    console.error('[package] ERROR: dist/index.html is missing.');
    process.exit(1);
  }

  const { files, bytes } = walkStats(DIST_DIR);
  if (files > MAX_FILES) {
    console.error(`[package] ERROR: dist contains ${files} files (limit ${MAX_FILES}).`);
    process.exit(1);
  }
  if (bytes > MAX_BYTES) {
    console.error(`[package] ERROR: dist is ${(bytes / (1024 * 1024)).toFixed(2)} MB (limit 500 MB).`);
    process.exit(1);
  }

  const topEntries = readdirSync(DIST_DIR);
  if (topEntries.length === 0) {
    console.error('[package] ERROR: dist directory is empty.');
    process.exit(1);
  }

  mkdirSync(RELEASE_DIR, { recursive: true });
  const zipPath = path.join(RELEASE_DIR, `gearwright-${version}.zip`);

  if (process.platform === 'win32') {
    const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (!existsSync(tarExe)) {
      console.error(`[package] ERROR: ${tarExe} not found — cannot build release zip.`);
      process.exit(1);
    }
    execFileSync(tarExe, ['-a', '-c', '-f', zipPath, '-C', DIST_DIR, ...topEntries], {
      cwd: ROOT,
      stdio: 'inherit'
    });
  } else {
    try {
      execFileSync('zip', ['-r', zipPath, ...topEntries], {
        cwd: DIST_DIR,
        stdio: 'inherit'
      });
    } catch {
      console.error('[package] ERROR: zip command is required on non-Windows platforms.');
      process.exit(1);
    }
  }

  const zipBytes = statSync(zipPath).size;
  console.log(
    `[package] created ${path.relative(ROOT, zipPath)} (${files} files, ${(bytes / (1024 * 1024)).toFixed(2)} MB unpacked, ${(zipBytes / (1024 * 1024)).toFixed(2)} MB zip)`
  );
}

main();
