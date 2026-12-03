// IndexNow (Bing, Yandex, Seznam, Naver…). One submission per release, never a mass resubmit.
// The list to submit lives in scripts/indexnow-release.txt (one URL per line, # comments allowed).
// Every URL must be in dist/urls.txt, i.e. indexable and in the sitemap (run node build.mjs first).
//   node scripts/indexnow.mjs --dry-run           -> print what would be sent
//   node scripts/indexnow.mjs                     -> submit the release list now
//   node scripts/indexnow.mjs --if-release-changed -> submit only if indexnow-release.txt changed in the
//                                                    deployed commit (used by .github/workflows/indexnow.yml)
//                                                    PLUS any URL removed by the deployed commit (see below)
//   node scripts/indexnow.mjs --urls-file <f>     -> submit the removed (404/301/noindex) URLs listed in <f>
// Removed URLs: Bing keeps recrawling URLs that now 404/301 until IndexNow is told (Bing Webmaster, Dec 3 2026:
// "Notify IndexNow of dead links"). They are never in the sitemap, so --if-release-changed also submits every
// URL the deployed commit removed: indexable URLs of the previous commit's build that are not in this build,
// deleted content/calculators/*.mjs pages and new literal redirect sources in vercel.json. Combine with
// --dry-run to print without submitting.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const SITE = 'https://calculator.rest';
const LIST = 'scripts/indexnow-release.txt';
const key = fs.readFileSync(path.join(root, 'scripts/.indexnow-key'), 'utf8').trim();
const indexable = new Set(fs.readFileSync(path.join(root, 'dist/urls.txt'), 'utf8').split('\n').filter(Boolean));
const urls = fs.readFileSync(path.join(root, LIST), 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);

const dry = process.argv.includes('--dry-run');
async function submit(list, label) {
  if (dry) { console.log(`IndexNow dry run (${label}): ${list.length} URLs\n${list.join('\n')}`); return; }
  const body = { host: 'calculator.rest', key, keyLocation: `${SITE}/${key}.txt`, urlList: list.slice(0, 10000) };
  const res = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  console.log(`IndexNow: submitted ${body.urlList.length} ${label} URLs → HTTP ${res.status}`);
  if (res.status >= 400) process.exit(1);
}

// One-off list of removed URLs (or paths): not checked against the sitemap, since they are not in it.
const fileIdx = process.argv.indexOf('--urls-file');
if (fileIdx > -1) {
  const list = [...new Set(fs.readFileSync(process.argv[fileIdx + 1], 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim())
    .filter(l => l.startsWith('/') || l.startsWith(SITE + '/')).map(l => (l.startsWith('/') ? SITE + l : l)))];
  const live = list.filter(u => indexable.has(u));
  if (live.length) { console.error(`IndexNow: refusing, these are indexable (not removed):\n${live.join('\n')}`); process.exit(1); }
  if (!list.length) { console.log('IndexNow: list is empty; nothing submitted.'); process.exit(0); }
  await submit(list, 'removed');
  process.exit(0);
}

// URLs the deployed commit removed (HEAD~1 -> HEAD). Builds HEAD~1 in a temporary worktree (about 2 s).
function removedByLastCommit() {
  const git = (c) => execSync(c, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const removed = new Set();
  for (const l of git('git diff --name-status HEAD~1 HEAD -- content/calculators').split('\n')) {
    const m = l.match(/^(D|R\d*)\s+content\/calculators\/([^/\s]+)\.mjs/);
    if (m) removed.add(`${SITE}/${m[2]}`);
  }
  for (const l of git('git diff HEAD~1 HEAD -- vercel.json').split('\n')) {
    const m = l.startsWith('+') && l.match(/"source":\s*"(\/[a-z0-9/-]+)"/);
    if (m) removed.add(SITE + m[1]);
  }
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'indexnow-prev-'));
  try {
    git(`git worktree add --detach "${tmp}" HEAD~1`);
    execSync('node build.mjs --quiet', { cwd: tmp, stdio: 'ignore' });
    for (const u of fs.readFileSync(path.join(tmp, 'dist/urls.txt'), 'utf8').split('\n').filter(Boolean)) removed.add(u);
  } catch (e) {
    console.log(`IndexNow: could not build the previous commit (${e.message.split('\n')[0]}); using deleted files only.`);
  } finally {
    try { git(`git worktree remove --force "${tmp}"`); } catch { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  return [...removed].filter(u => !indexable.has(u));
}

if (process.argv.includes('--if-release-changed')) {
  let changed = false;
  try { changed = execSync('git diff --name-only HEAD~1 HEAD', { cwd: root }).toString().split('\n').includes(LIST); }
  catch { console.log('IndexNow: cannot diff against the previous commit; submitting nothing.'); process.exit(0); }
  const removed = removedByLastCommit();
  if (removed.length) await submit(removed, 'removed');
  else console.log('IndexNow: no URL removed in this deploy.');
  if (!changed) { console.log(`IndexNow: ${LIST} unchanged in this deploy; release list not submitted.`); process.exit(0); }
}
const bad = urls.filter(u => !indexable.has(u));
if (bad.length) { console.error(`IndexNow: refusing, not indexable / not in sitemap:\n${bad.join('\n')}`); process.exit(1); }
if (!urls.length) { console.log('IndexNow: release list is empty; nothing submitted.'); process.exit(0); }
await submit(urls, 'release');
