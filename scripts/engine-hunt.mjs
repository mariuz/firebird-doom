// engine-hunt.mjs – starts the page over and over, PAGES at a time, as the co-op test does, and
// reports any engine that stops on the way (WebKit's occasional "Out of bounds memory access",
// docs/ROADMAP.md). Built on a debug engine (FIREBIRD_WASM_DIR=… npm run build, from
// electric-firebird's build.sh --debug), a stop says where: an out-of-bounds or null access stops
// at the instruction that made it, with function names in the stack. Not a test.
//   node scripts/engine-hunt.mjs [ROUNDS] [PAGES]      (BROWSER=webkit|firefox|chromium; serves dist/)
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import * as pw from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const [rounds = 20, pages = 2] = process.argv.slice(2).map(Number);
const kind = process.env.BROWSER ?? 'webkit';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const p = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(dist) || !fs.existsSync(p)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(p)] ?? 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(0);
const url = `http://localhost:${server.address().port}/`;
const browser = await pw[kind].launch();
const stops = [];
for (let r = 1; r <= rounds; r++) {
  const ctxs = await Promise.all(Array.from({ length: pages }, () => browser.newContext()));
  const logs = ctxs.map(() => []);
  const ps = await Promise.all(ctxs.map(async (c, i) => {
    const page = await c.newPage();
    page.on('console', (m) => { if (m.type() === 'error' || /Aborted|RuntimeError|memory access/i.test(m.text())) logs[i].push(m.text()); });
    page.on('pageerror', (e) => logs[i].push(`pageerror: ${e.stack ?? e.message}`));
    page.on('crash', () => logs[i].push('the page crashed'));
    return page;
  }));
  const ends = await Promise.all(ps.map(async (page, i) => {
    try {
      await page.goto(url);
      // (up: the title loop running; down: an engine stopped, the status line says so)
      return await page.waitForFunction(() => (window.doom?.title ? 'up'
        : /Aborted|RuntimeError|memory access|unreachable/i.test(document.getElementById('status')?.textContent ?? '') ? 'down' : null),
      null, { timeout: 180000, polling: 100 }).then((h) => h.jsonValue());
    } catch (err) { return `no answer (${err.message.split('\n')[0]})`; }
  }));
  ends.forEach((e, i) => {
    // (SAFE_HEAP=2 reports the misaligned access the engine makes at start, and lets it through)
    const bad = logs[i].filter((l) => !/Failed to load resource|AudioContext|access control checks|^alignment fault$/.test(l));
    if (e !== 'up' || bad.length) stops.push({ round: r, page: i + 1, end: e, log: bad });
  });
  console.log(`round ${r}: ${ends.join(', ')}`);
  await Promise.all(ctxs.map((c) => c.close().catch(() => {})));
}
await browser.close();
server.close();
for (const s of stops) console.log(`\nround ${s.round}, page ${s.page}: ${s.end}\n  ${s.log.join('\n  ')}`);
console.log(`${kind}: ${rounds} rounds of ${pages} pages, ${stops.length} stopped`);
process.exit(stops.length ? 1 : 0);
