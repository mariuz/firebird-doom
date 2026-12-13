// coop-browser-test.mjs – co-op in two real pages over a real WebRTC link, in
// headless Chromium: the host's invite and the guest's reply swapped through
// the Co-op panel, Start, both browsers in the same game (each through its
// own player's eyes), the guest's keys moving the guest on both screens, the
// consistency checks agreeing for hundreds of tics; the guest leaving and the host
// playing on, then letting them back in from a save of the game as it stands. Then a deathmatch: the mode, timer and launch options from
// the panel, the players at deathmatch starts with every key, a frag in both games.
// Then four players, the host relaying for all three guests.
//
//   npm run test:coop
//
// Like browser-test.mjs it serves dist/ itself. The two pages are separate
// browser contexts, as two players' browsers would be; ICE finds them on this
// machine (mDNS names off, so the host candidates are plain addresses).
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, browserName } from './launch-browser.mjs';
import { startRelay } from './relay-dev.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const assert = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) failures++; };

const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const server = spawn(process.execPath, [path.join(root, 'scripts/build.mjs'), '--serve'], {
  env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
});
// (stopped however the test ends: a browser that won't launch would otherwise leave it running)
process.on('exit', () => server.kill());
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => { if (String(d).includes('serving')) resolve(); });
  server.on('exit', (code) => reject(new Error(`the server exited (${code})`)));
});

const browser = await launchBrowser();   // (BROWSER=firefox or webkit for those)
console.log(`(in ${browserName} ${browser.version()})`);
const errors = [];
const consoleLog = [];
const stacks = [];   // (where each page error came from, printed if there are any)
try {
  const open = async (who, query = '') => {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { errors.push(`${who}: ${e.message}`); stacks.push(`${who}: ${e.stack}`); });
    const recent = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleLog.push(`${who}: ${m.text().slice(0, 300)}`);
      recent.push(`${m.type()}: ${m.text().slice(0, 200)}`);
    });
    page.setDefaultTimeout(120000);
    // (Firefox from 127.0.0.1, not localhost: Firefox 155 gathers no ICE candidates at all on a
    // page from http://localhost, so two pages there never connect; from 127.0.0.1 they do.
    // Chromium and WebKit connect from localhost, as they always have)
    await page.goto(`http://${browserName === 'firefox' ? '127.0.0.1' : 'localhost'}:${port}/${query}`);
    // A page that doesn't start says where it stopped. In WebKit on CI the engine has now
    // and then trapped while a second page started ("Out of bounds memory access", about
    // a few co-op runs in a dozen; docs/ROADMAP.md): then it's reloaded once, as a player would,
    // and the test says so
    const started = () => page.waitForFunction(() => window.doom?.title || /memory access|RuntimeError/i.test(document.getElementById('status')?.textContent ?? ''),
      null, { timeout: 120000, polling: 100 }).then(() => page.evaluate(() => !!window.doom?.title));
    let up = await started().catch(() => false);
    if (!up) {
      const at = await page.evaluate(() => document.getElementById('status')?.textContent).catch((e) => e.message);
      console.log(`WARNING: the ${who}'s page didn't start: its status "${at}"; the console:\n  ${recent.slice(-8).join('\n  ')}\n  reloading it once`);
      await page.reload();
      up = await started().catch(() => false);
      if (!up) throw new Error(`the ${who}'s page didn't start, twice`);
    }
    await page.evaluate(() => { document.getElementById('net').open = true; });
    return page;
  };
  const [host, guest] = [await open('host'), await open('guest')];
  // (a wait that times out says where both pages were: the panel, the lockstep, the frame loop)
  const until = (page, fn, arg, timeout = 120000) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).catch(async (err) => {
    const where = async (p) => p.evaluate(() => ({ net: document.getElementById('net-status')?.textContent, status: document.getElementById('status')?.textContent,
      screen: window.doom?.screen, debug: window.doom?.debug })).catch((e) => e.message);
    throw new Error(`${err.message.split('\n')[0]} waiting on the ${page === host ? 'host' : 'guest'} for ${String(fn).slice(0, 100)}; the host: ${JSON.stringify(await where(host))}; the guest: ${JSON.stringify(await where(guest))}`);
  });
  const value = (page, id) => page.evaluate((i) => document.getElementById(i).value, id);
  const status = (page) => page.evaluate(() => document.getElementById('net-status').textContent);

  // the handshake: invite → reply → connect, as the HOST page's player N. A connection that doesn't
  // open in a minute is given up on both pages, which say so (OPEN_TIMEOUT in net.js: WebKit on CI,
  // now and then); then a new invite, once, as a player would, and the test says so
  const handshake = async (h, g, n) => {
    for (let attempt = 1; ; attempt++) {
      await h.evaluate(() => document.getElementById('net-host').click());
      await until(h, () => document.getElementById('net-out').value.length > 50);
      const invite = await value(h, 'net-out');
      await g.evaluate(() => document.getElementById('net-join').click());
      await g.fill('#net-in', invite);
      await g.evaluate(() => document.getElementById('net-connect').click());
      await until(g, () => document.getElementById('net-out').value.length > 50);
      const reply = await value(g, 'net-out');
      await h.fill('#net-in', reply);
      await h.evaluate(() => document.getElementById('net-connect').click());
      // (a WebRTC connection can take a while on a loaded machine: Firefox in CI took over 30 s)
      const opened = (k) => new RegExp(`^${k} players`).test(document.getElementById('net-status').textContent);
      const gaveUp = () => /didn't open/.test(document.getElementById('net-status').textContent);
      await until(h, (k) => new RegExp(`^${k} players`).test(document.getElementById('net-status').textContent)
        || /didn't open/.test(document.getElementById('net-status').textContent), n, 150000);
      const ok = await h.evaluate(opened, n);
      if (ok) {
        await until(g, () => /^Connected/.test(document.getElementById('net-status').textContent), null, 120000);
        return { invite, reply, attempt };
      }
      const why = [await status(h), await g.evaluate(() => document.getElementById('net-status').textContent)];
      if (attempt === 2 || !(await h.evaluate(gaveUp))) throw new Error(`player ${n}'s connection didn't open, twice: ${why.join(' / ')}`);
      console.log(`WARNING: player ${n}'s connection didn't open, and both pages said so ("${why[0]}" / "${why[1]}"): a new invite`);
      await until(g, () => /didn't open|^Paste|^Making/.test(document.getElementById('net-status').textContent)
        || !document.getElementById('net-join').disabled, null, 90000).catch(() => {});
    }
  };
  // a connection that never opens is given up, both ways, with the time it waited (here 2 s; a minute
  // in the game): a guest whose host never answers, a host whose guest has gone
  const t0 = Date.now();
  const gaveUp = await host.evaluate(() => window.doom.openTimeoutCheck(2000));
  const waited = (Date.now() - t0) / 1000;
  // (and says where it had got to: ICE's state and each side's candidates, for WebKit's hang on CI)
  assert(/didn't open in 2 s \(ICE \w+, gathering \w+, connection \w+; our candidates: .+; theirs: .+\)/.test(gaveUp.guest)
      && /didn't open in 2 s \(ICE /.test(gaveUp.host) && waited >= 4 && waited < 30,
    `a connection that never opens is given up: the guest's "${gaveUp.guest}", the host's "${gaveUp.host}" (${waited.toFixed(1)} s for both)`);
  const first = await handshake(host, guest, 2);
  assert(first.invite !== first.reply && /^[A-Za-z0-9+/=]+$/.test(first.invite + first.reply),
    `the invite and the reply are codes to copy and paste (${first.invite.length} and ${first.reply.length} characters)`);
  assert(true, `connected: the host says "${(await status(host)).slice(0, 40)}…", the guest "${(await status(guest)).slice(0, 40)}…"${first.attempt > 1 ? ' (at the second invite)' : ''}`);

  // Start: both into the host's map, the host player 1 and the guest player 2
  const mapName = await value(host, 'map');
  await host.click('#net-start');
  for (const p of [host, guest]) {
    // (the level is loaded once the melt is over and the netgame's first tics have run)
    await until(p, () => window.doom.net?.tic > 10 && window.doom.screen === 'level' && !window.doom.melting);
  }
  const who = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net)));
  const maps = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.sql('SELECT g.map_name, g.players, v.player_id FROM game g CROSS JOIN viewcfg v').then((r) => r[0]))));
  assert(who[0].me === 1 && who[1].me === 2 && who[0].players === 2 && who[1].players === 2
    && maps.every((m) => m.MAP_NAME.trim() === mapName && m.PLAYERS === 2) && maps[0].PLAYER_ID === 1 && maps[1].PLAYER_ID === 2,
    `Start: both browsers in ${mapName}, two players; the host sees through player 1, the guest through player 2`);

  // the guest walks: player 2 moves on both screens, player 1 doesn't
  const players = (p) => p.evaluate(() => window.doom.sql(
    "SELECT p.id, CAST(t.x AS INTEGER) x, CAST(t.y AS INTEGER) y FROM player p JOIN things t ON t.id = p.thing_id ORDER BY p.id"));
  /**
   * The guest holds W until player 2 has gone FAR units on the host's screen; if
   * that gets nowhere in 4 s (a wall ahead: E1M2's starts face one), S. How far it went.
   */
  const walk = async (far = 64) => {
    const from = (await players(host))[1];
    let moved = 0;
    for (const key of ['KeyW', 'KeyS']) {
      await guest.keyboard.down(key);
      for (let i = 0; i < (key === 'KeyW' ? 20 : 150) && moved <= far; i++) {
        await guest.waitForTimeout(200);
        const at = (await players(host))[1];
        moved = Math.hypot(at.X - from.X, at.Y - from.Y);
      }
      await guest.keyboard.up(key);
      if (moved > far) break;
    }
    return moved;
  };
  /**
   * The two games at the same tic: the next consistency checksum both pages have
   * made (every 35 tics) after now. (Reading the tables live would catch the
   * two at different tics: the lockstep lets one run a few tics ahead.)
   */
  const agree = async () => {
    const after = Math.max(...await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net.tic))));
    const common = (sums) => Object.keys(sums[0]).map(Number).filter((t) => t > after && t in sums[1]);
    for (let i = 0; i < 300; i++) {
      const sums = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net.sums)));
      const tics = common(sums);
      if (tics.length) return { tic: tics[0], same: sums[0][tics[0]] === sums[1][tics[0]] };
      await host.waitForTimeout(100);
    }
    return { tic: null, same: false };
  };
  const before = await players(host);
  await guest.click('#screen', { position: { x: 300, y: 200 } }).catch(() => {});
  const moved = await walk();
  const a = await players(host);
  assert(moved > 64 && a[0].X === before[0].X && a[0].Y === before[0].Y,
    `the guest's W moves player 2 on the host's screen (${moved.toFixed(0)} units), and not player 1`);
  const same = await agree();
  assert(same.same, `…and both browsers' games are the same at tic ${same.tic} (their checksums)`);

  // a while longer, both firing: the checksums every 35 tics still agree
  const tics = async () => Math.min(...await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net.tic))));
  const firing = await tics();
  await host.keyboard.down('ControlLeft');
  await guest.keyboard.down('ControlLeft');
  for (let i = 0; i < 600 && (await tics()) < firing + 175; i++) await host.waitForTimeout(100);   // (5 s of game, however slow the machine)
  await host.keyboard.up('ControlLeft');
  await guest.keyboard.up('ControlLeft');
  const nets = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net)));
  if (process.env.DBG) console.log('firing:', JSON.stringify(await Promise.all([host, guest].map((p) => p.evaluate(() => ({ debug: window.doom.debug, status: document.getElementById('status').textContent, screen: window.doom.screen }))))), JSON.stringify(consoleLog.slice(-6)));
  assert(nets.every((n) => !n.error) && Math.min(nets[0].tic, nets[1].tic) >= firing + 175,
    `${Math.min(nets[0].tic, nets[1].tic)} tics in lockstep, the last 175 both firing, and every consistency check agrees`);

  // chat: T, a line, Enter. Its characters go a tic at a time in the host's
  // ticcmds; the guest's page shows it by the host's colour. The W in it
  // doesn't walk player 1: the open line takes the key
  const p1 = (await players(host))[0];
  await host.keyboard.press('t');
  const typing = await host.evaluate(() => window.doom.chat.on);
  await host.keyboard.type('wow, hi');
  const typed = await host.evaluate(() => window.doom.chat.line);
  await host.keyboard.press('Enter');
  await until(guest, () => window.doom.message === 'g:WOW, HI', null, 20000);
  const heard = await Promise.all([host, guest].map((p) => p.evaluate(() => ({ message: window.doom.message, chat: window.doom.chat }))));
  const p1after = (await players(host))[0];
  assert(typing && typed === 'WOW, HI' && heard[0].message === 'WOW, HI' && heard[1].message === 'g:WOW, HI' && !heard[0].chat.on && heard[0].chat.queued === 0
    && p1after.X === p1.X && p1after.Y === p1.Y,
    `the host chats: "${heard[0].message}" on their screen, "${heard[1].message}" on the guest's, and the W typed didn't move player 1`);
  const chatted = await agree();
  assert(chatted.same && !(await host.evaluate(() => window.doom.net.error)), `the chat changed nothing in the game: the checksums still agree at tic ${chatted.tic}`);

  // pause in a netgame (BTS_PAUSE): the host's P pauses both games on the same tic; the
  // tics still go round, the world stands still; the guest's P lets both go on
  const gameTic = (p) => p.evaluate(() => window.doom.sql('SELECT tic FROM game').then((r) => r[0].TIC));
  await host.evaluate(() => document.activeElement?.blur());
  await host.keyboard.press('p');
  await until(host, () => window.doom.net.paused, null, 60000);   // (a loaded machine: the pause rides the next ticcmd)
  await until(guest, () => window.doom.net.paused, null, 60000);
  const held = await Promise.all([host, guest].map(gameTic));
  const lock0 = await guest.evaluate(() => window.doom.net.tic);
  await host.waitForTimeout(1500);
  const stillHeld = await Promise.all([host, guest].map(gameTic));
  const lock1 = await guest.evaluate(() => window.doom.net.tic);
  await guest.evaluate(() => document.activeElement?.blur());
  await guest.keyboard.press('p');
  await until(host, () => !window.doom.net.paused, null, 20000);
  await until(guest, () => !window.doom.net.paused, null, 20000);
  await host.waitForTimeout(800);
  const going = await Promise.all([host, guest].map(gameTic));
  assert(held[0] === held[1] && stillHeld[0] === held[0] && stillHeld[1] === held[1] && lock1 > lock0 && going.every((t) => t > held[0]),
    `the host's P pauses both games at tic ${held[0]} (the tics go round, ${lock0} → ${lock1}, the world doesn't); the guest's P lets both go on (${going.join(', ')})`);

  // save in a netgame (BTS_SAVEGAME): the host saves into slot 5, and both browsers
  // write the same game into their slot 5 on the same tic, the host's named, the guest's NETGAME
  await host.evaluate(() => window.doom.menu.actions.save(4, 'COOP TEST'));
  // (polled from here: waitForFunction takes a promise for a truthy answer)
  for (const p of [host, guest]) {
    for (let i = 0; i < 200 && !(await p.evaluate(() => window.doom.saveRecord(4).then((r) => !!r?.save))); i++) await p.waitForTimeout(100);
  }
  const recs = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.saveRecord(4).then((r) => ({ name: r.name, map: r.map, tables: JSON.stringify(r.save.tables) })))));
  const savedSame = await agree();
  assert(recs[0].name === 'COOP TEST' && recs[1].name === 'NETGAME' && recs[0].map === recs[1].map && recs[0].tables === recs[1].tables && savedSame.same,
    `the host saves: both browsers write the same game into slot 5 (the host's "${recs[0].name}", the guest's "${recs[1].name}"), and play on in step`);

  // the automap in co-op: both players' arrows, green and grey (AM_drawPlayers)
  const arrowsNow = async (p) => {
    await p.keyboard.press('Tab');
    await until(p, () => window.doom.automap.open && window.doom.automap.arrows.length > 0, null, 20000);
    // (the arrows are those drawn last: two frames drawn with the map open, however long they take
    // – a fixed wait beside the other tests could read the last game's)
    const f = await p.evaluate(() => window.doom.debug.frames);
    await until(p, (n) => window.doom.debug.frames > n + 2 && window.doom.automap.open, f, 30000);
    const arrows = await p.evaluate(() => window.doom.automap.arrows);
    await p.keyboard.press('Tab');
    return arrows;
  };
  const coopArrows = await arrowsNow(guest);
  assert(JSON.stringify(coopArrows) === JSON.stringify([{ id: 1, color: 112 }, { id: 2, color: 96 }]),
    `co-op automap: everyone's arrow, each in their colour (${JSON.stringify(coopArrows)})`);

  // F12 (G_Responder's spy mode): the guest's view goes to player 1's eyes – where player 1
  // stands, looking where they look – while its status bar, automap and sound stay player 2's;
  // F12 again, and it's back (two players: round to the console player)
  const viewOf = (pg) => pg.evaluate(async () => {
    const f = window.doom.debug.frames;
    for (let i = 0; i < 200 && window.doom.debug.frames < f + 3; i++) await new Promise((r) => setTimeout(r, 50));
    const at = await window.doom.sql("SELECT p.id, t.x, t.y, t.angle FROM player p JOIN things t ON t.id = p.thing_id ORDER BY p.id");
    return { shown: window.doom.displayPlayer, view: window.doom.view, at, arrows: window.doom.automap.arrows };
  });
  await guest.evaluate(() => document.activeElement?.blur());
  await guest.keyboard.press('F12');
  const spying = await viewOf(guest);
  const near = (v, p) => p && Math.hypot(v.x - p.X, v.y - p.Y) < 1;
  await guest.keyboard.press('F12');
  const home = await viewOf(guest);
  const spyArrows = await arrowsNow(guest);
  assert(spying.shown === 1 && spying.view.player === 1 && near(spying.view, spying.at[0]) && !near(spying.view, spying.at[1])
      && home.shown === 2 && home.view.player === 2 && near(home.view, home.at[1]) && JSON.stringify(spyArrows) === JSON.stringify(coopArrows),
    `F12 in co-op: the guest sees through player 1's eyes (${spying.view.x.toFixed(0)}, ${spying.view.y.toFixed(0)}), and F12 again back through its own (${home.view.x.toFixed(0)}, ${home.view.y.toFixed(0)}); its automap stays its own`);

  // a level exit: everyone to the intermission, then on to the next map together. (The
  // nearest line ahead of player 1 becomes a W1 exit on both pages, before anyone reaches it:
  // a change to the map that's the same in both games.)
  const line = await host.evaluate(async () => {
    const [p] = await window.doom.sql('SELECT t.x, t.y, t.angle FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 1');
    const lines = await window.doom.sql('SELECT l.id, l.back_side, a.x x1, a.y y1, b.x x2, b.y y2 FROM linedefs l JOIN vertexes a ON a.id = l.v1 JOIN vertexes b ON b.id = l.v2');
    const dx = Math.cos(p.ANGLE), dy = Math.sin(p.ANGLE);
    let best = null;
    for (const l of lines) {
      const ex = l.X2 - l.X1, ey = l.Y2 - l.Y1, den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((l.X1 - p.X) * ey - (l.Y1 - p.Y) * ex) / den;
      const u = ((l.X1 - p.X) * dy - (l.Y1 - p.Y) * dx) / den;
      if (t > 20 && u >= 0 && u <= 1 && (!best || t < best.t)) best = { id: l.ID, t, two: l.BACK_SIDE != null };
    }
    return best;
  });
  assert(line?.two, `the nearest line ahead of player 1 is line ${line?.id}, ${Math.round(line?.t)} units off, and passable`);
  for (const p of [host, guest]) await p.evaluate((id) => window.doom.sql(`UPDATE linedefs SET special = 52 WHERE id = ${id}`), line.id);
  await host.keyboard.down('KeyW');
  for (const p of [host, guest]) await until(p, () => window.doom.screen === 'intermission', null, 30000);
  await host.keyboard.up('KeyW');
  assert(true, 'player 1 crosses the exit: both browsers go to the intermission');
  // each player hurries their own intermission along; the game waits for both
  const through = async (p) => {
    for (let i = 0; i < 60 && !(await p.evaluate(() => window.doom.screen === 'level' && !window.doom.melting)); i++) {
      // (held a few tics: a press and release with no frame between, as Firefox's
      // press() sends them, never reaches the ticcmd, as in DOOM)
      await p.keyboard.down('Space');
      await p.waitForTimeout(100);
      await p.keyboard.up('Space');
      await p.waitForTimeout(300);
    }
  };
  await Promise.all([through(host), through(guest)]);
  // (SCREEN reads 'level' while the next map is still loading: wait for E1M2 in the
  // tables with both players, and the melt over)
  const onE1M2 = (p) => p.evaluate(async () => !window.doom.melting && window.doom.screen === 'level'
    && (await window.doom.sql("SELECT g.map_name, (SELECT COUNT(*) FROM player p JOIN things t ON t.id = p.thing_id) n FROM game g")
      .then((r) => r[0].MAP_NAME.trim() === 'E1M2' && r[0].N === 2)));
  for (const p of [host, guest]) {
    for (let i = 0; i < 600 && !(await onE1M2(p)); i++) await p.waitForTimeout(100);
  }
  const t1 = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.net.tic)));
  const moved2 = await walk(8);   // (E1M2's player 2 start is a tight spot)
  const later = await agree();
  const next = await Promise.all([host, guest].map((p) => p.evaluate(async () => ({
    net: window.doom.net, map: (await window.doom.sql('SELECT map_name FROM game'))[0].MAP_NAME.trim(),
    players: (await window.doom.sql('SELECT COUNT(*) n FROM player'))[0].N,
  }))));
  assert(next.every((n) => n.map === 'E1M2' && n.players === 2 && !n.net.error && n.net.tic > Math.max(...t1)) && moved2 > 8 && later.same,
    `…and both go on to ${next[0].map} together: two players, player 2 walks (${moved2.toFixed(0)} units), the games agree at tic ${later.tic}`);

  // the guest leaves: the host's game goes on without them (D_QuitNetGame), player 2's body
  // standing where it was, out of the game…
  await guest.evaluate(() => document.getElementById('net-leave').click());   // (the page reflows as it plays: no pointer)
  await until(host, () => /Out of it: player 2/.test(document.getElementById('net-status').textContent), null, 30000);
  const gone0 = await host.evaluate(() => window.doom.net.tic);
  // (eleven tics, however long they take: Firefox's frames on a CI runner are slow – 9 in 1.5 s once)
  await until(host, (t) => window.doom.net?.tic > t + 10 || !!window.doom.net?.error, gone0, 30000).catch(() => {});
  const gone = await host.evaluate(async () => ({ tic: window.doom.net.tic, error: window.doom.net.error,
    in2: (await window.doom.sql('SELECT in_game FROM player WHERE id = 2'))[0].IN_GAME,
    invite: document.getElementById('net-host').textContent, can: !document.getElementById('net-host').disabled }));
  assert(!gone.error && gone.tic > gone0 + 10 && gone.in2 === 0 && /player 2 back/.test(gone.invite) && gone.can,
    `the guest leaves: the host plays on without them (tic ${gone0} → ${gone.tic}), player 2 out of the game, and "${gone.invite}"`);
  // …and lets them back in: a new invite, the guest joins, and starts from the host's save at the
  // tic it was made; the two games agree, and player 2 walks again
  await host.evaluate(() => document.getElementById('net-host').click());
  await until(host, () => document.getElementById('net-out').value.length > 50);
  await guest.evaluate(() => document.getElementById('net-join').click());
  await guest.fill('#net-in', await value(host, 'net-out'));
  await guest.evaluate(() => document.getElementById('net-connect').click());
  await until(guest, () => document.getElementById('net-out').value.length > 50);
  await host.fill('#net-in', await value(guest, 'net-out'));
  await host.evaluate(() => document.getElementById('net-connect').click());
  await until(guest, () => window.doom.net && !window.doom.net.error && window.doom.screen === 'level' && window.doom.settled, null, 120000);
  const rejoined = await agree();
  await guest.evaluate(() => document.activeElement?.blur());   // (out of the code box: game keys typed there are text)
  const moved3 = await walk(8);
  const back = await host.evaluate(async () => ({ in2: (await window.doom.sql('SELECT in_game FROM player WHERE id = 2'))[0].IN_GAME,
    status: document.getElementById('net-status').textContent }));
  const gtic = await guest.evaluate(() => window.doom.net.tic);
  assert(rejoined.same && back.in2 === 1 && moved3 > 8 && !/Out of it/.test(back.status),
    `…and invites them back: player 2 rejoins from the host's save (at tic ${gtic} now), the games agree at tic ${rejoined.tic}, and player 2 walks (${moved3.toFixed(0)} units)`);
  // (and goes again, for what follows)
  await guest.evaluate(() => document.getElementById('net-leave').click());
  await until(host, () => /Out of it: player 2/.test(document.getElementById('net-status').textContent), null, 30000);

  // again, as a deathmatch with a timer: the host's choice reaches the guest
  await host.evaluate(() => document.getElementById('net-leave').click());
  await host.evaluate(() => document.getElementById('net-host').click());
  await until(host, () => document.getElementById('net-out').value.length > 50);
  await guest.evaluate(() => document.getElementById('net-join').click());
  await guest.fill('#net-in', await value(host, 'net-out'));
  await guest.evaluate(() => document.getElementById('net-connect').click());
  await until(guest, () => document.getElementById('net-out').value.length > 50);
  await host.fill('#net-in', await value(guest, 'net-out'));
  await host.evaluate(() => document.getElementById('net-connect').click());
  await until(host, () => /^2 players/.test(document.getElementById('net-status').textContent), null, 120000);   // (a loaded machine: the second connection can be slow)
  await host.selectOption('#net-mode', '1');
  await host.fill('#net-timer', '5');
  // (and the launch options: -nomonsters and -fast on, -respawn off)
  await host.evaluate(() => { for (const o of ['nomonsters', 'fast']) document.getElementById(`net-${o}`).checked = true; });
  await host.evaluate(() => document.getElementById('net-start').click());
  for (const p of [host, guest]) {
    try {
      await until(p, () => window.doom.net?.tic > 10 && window.doom.screen === 'level' && !window.doom.melting, null, 120000);
    } catch (e) {
      if (process.env.DBG) {
        for (const q of [host, guest]) console.log(JSON.stringify(await q.evaluate(() => ({ net: window.doom.net, screen: window.doom.screen, melting: window.doom.melting, status: document.getElementById('net-status').textContent, title: !!window.doom.title, demo: window.doom.demo.attract, msg: document.getElementById('status').textContent, debug: window.doom.debug }))));
        await host.waitForTimeout(1000);
        console.log('a second later:', JSON.stringify(await Promise.all([host, guest].map((q) => q.evaluate(() => window.doom.debug)))));
      }
      throw e;
    }
  }
  const dm = await Promise.all([host, guest].map((p) => p.evaluate(async () => ({
    net: window.doom.net,
    game: (await window.doom.sql('SELECT deathmatch, time_limit, map_name, nomonsters, respawn, fast FROM game'))[0],
    players: await window.doom.sql('SELECT p.id, p.keycards, t.x, t.y FROM player p JOIN things t ON t.id = p.thing_id ORDER BY p.id'),
    starts: await window.doom.sql('SELECT x, y FROM map_things WHERE ttype = 11'),
    monsters: (await window.doom.sql("SELECT COUNT(*) n FROM things WHERE kind = 'monster'"))[0].N,
    mode: document.getElementById('net-mode').value, timer: document.getElementById('net-timer').value,
    boxes: ['nomonsters', 'respawn', 'fast'].map((o) => document.getElementById(`net-${o}`).checked),
  }))));
  assert(dm.every((d) => d.net.nomonsters === 1 && d.net.respawn === 0 && d.net.fast === 1 && d.game.NOMONSTERS === 1 && d.game.RESPAWN === 0 && d.game.FAST === 1
    && d.monsters === 0 && JSON.stringify(d.boxes) === '[true,false,true]'),
    `the host's launch options reach the guest's panel and both games: -nomonsters (${dm.map((d) => d.monsters).join('/')} monsters) and -fast on, -respawn off`);
  const onStart = (d) => d.players.every((p) => d.starts.some((s) => s.X === p.X && s.Y === p.Y));
  assert(dm.every((d) => d.net.deathmatch === 1 && d.net.timer === 5 && d.game.DEATHMATCH === 1 && d.game.TIME_LIMIT === 5 && d.mode === '1' && d.timer === '5'
    && onStart(d) && d.players.every((p) => p.KEYCARDS === 7)) && JSON.stringify(dm[0].players) === JSON.stringify(dm[1].players),
    `a deathmatch with a 5-minute timer: both pages in it, the players on deathmatch starts with every key (${JSON.stringify(dm[0].players.map((p) => [p.X, p.Y]))})`);
  // the automap in deathmatch: only your own arrow
  await guest.evaluate(() => document.activeElement?.blur());
  const dmArrows = await arrowsNow(guest);
  assert(JSON.stringify(dmArrows) === JSON.stringify([{ id: 2, color: 96 }]), `deathmatch automap: only your own arrow (${JSON.stringify(dmArrows)})`);
  // …and no spying in deathmatch (singledemo || !deathmatch): F12 leaves the view its own
  await guest.keyboard.press('F12');
  const dmSpy = await viewOf(guest);
  assert(dmSpy.shown === 2 && dmSpy.view.player === 2, `F12 in deathmatch: the view stays your own (player ${dmSpy.shown})`);
  // the guest kills the host: a frag for player 2, on both status bars' numbers. (The damage goes
  // into each page's database directly, not through the ticcmds, so the two may take it on
  // different tics: then the next checksum stops the game, as it should – the wait after the
  // guest leaves takes that too)
  await guest.evaluate(() => window.doom.sql('EXECUTE PROCEDURE damage_player(1000, (SELECT thing_id FROM player WHERE id = 2), 1)'));
  await host.evaluate(() => window.doom.sql('EXECUTE PROCEDURE damage_player(1000, (SELECT thing_id FROM player WHERE id = 2), 1)'));
  await host.waitForTimeout(1500);
  const fr = await Promise.all([host, guest].map((p) => p.evaluate(() => window.doom.sql('SELECT killer, victim, n FROM frags WHERE n > 0'))));
  assert(fr.every((f) => f.length === 1 && f[0].KILLER === 2 && f[0].VICTIM === 1 && f[0].N === 1),
    `player 2 kills player 1: frags[2][1] = 1 in both games`);
  await guest.evaluate(() => document.getElementById('net-leave').click());

  // loading a netgame (-loadgame): the host starts from the co-op save of slot 5. The save goes
  // in the start message, and both games restore it before the first tic: its map, its tic, its
  // rules (co-op, though the panel still says deathmatch). (The guest gone, the host plays on alone.)
  await until(host, () => /Out of it: player 2|^Stopped: out of sync/.test(document.getElementById('net-status').textContent), null, 30000);
  await host.evaluate(() => document.getElementById('net-leave').click());
  await host.evaluate(() => document.getElementById('net-host').click());
  await until(host, () => document.getElementById('net-out').value.length > 50);
  await guest.evaluate(() => document.getElementById('net-join').click());
  await guest.fill('#net-in', await value(host, 'net-out'));
  await guest.evaluate(() => document.getElementById('net-connect').click());
  await until(guest, () => document.getElementById('net-out').value.length > 50);
  await host.fill('#net-in', await value(guest, 'net-out'));
  await host.evaluate(() => document.getElementById('net-connect').click());
  await until(host, () => /^2 players/.test(document.getElementById('net-status').textContent), null, 120000);
  const savedGame = await host.evaluate(() => window.doom.saveRecord(4).then((r) => {
    const g = r.save.tables.game;
    return { map: r.map, tic: g.rows[0][g.cols.indexOf('tic')] };
  }));
  await host.selectOption('#net-save', '4');
  await host.evaluate(() => document.getElementById('net-start').click());
  for (const p of [host, guest]) await until(p, () => window.doom.net?.tic > 10 && window.doom.screen === 'level' && !window.doom.melting, null, 120000);
  const loaded = await Promise.all([host, guest].map((p) => p.evaluate(async () => ({
    net: window.doom.net,
    game: (await window.doom.sql('SELECT tic, map_name, deathmatch, players FROM game'))[0],
    mode: document.getElementById('net-mode').value,
  }))));
  const loadedSame = await agree();
  assert(loaded.every((d) => d.game.MAP_NAME.trim() === savedGame.map && d.game.TIC >= savedGame.tic && d.net.tic < savedGame.tic
      && d.game.DEATHMATCH === 0 && d.net.deathmatch === 0 && d.mode === '0' && d.game.PLAYERS === 2) && loadedSame.same,
    `the host starts from its save: both games are on ${savedGame.map} at the save's tic ${savedGame.tic} and on (${loaded.map((d) => d.game.TIC).join(', ')}; ${loaded[0].net.tic} tics since the start), co-op as saved, and in step (tic ${loadedSame.tic})`);
  // the host leaves (not vanilla: DOOM's game ended with its arbitrator): the guest takes over as
  // the host and plays on alone, player 1 out of the game; the host's own page shows no error
  await host.evaluate(() => document.getElementById('net-leave').click());
  await until(guest, () => window.doom.net?.host === 2 && /Out of it: player 1/.test(document.getElementById('net-status').textContent), null, 30000);
  const took = await guest.evaluate(() => window.doom.net.tic);
  await until(guest, (t) => window.doom.net?.tic > t + 10 || !!window.doom.net?.error, took, 30000).catch(() => {});
  const hostGone = await guest.evaluate(async () => ({ net: window.doom.net, panel: document.getElementById('net-status').textContent, said: window.doom.message,
    in1: (await window.doom.sql('SELECT in_game FROM player WHERE id = 1'))[0].IN_GAME }));
  await host.waitForTimeout(500);
  const hostSide = await host.evaluate(() => document.getElementById('status').textContent);
  assert(!hostGone.net.error && hostGone.net.tic > took + 10 && hostGone.in1 === 0 && /\(the host\)/.test(hostGone.panel) && !/Error/.test(hostSide),
    `the host leaves: the guest takes over as the host and plays on alone (tic ${took} → ${hostGone.net.tic}), player 1 out of the game ("${hostGone.panel}"); the host's own page shows no error`);
  await guest.evaluate(() => document.getElementById('net-leave').click());

  // four players: the host invites three guests in turn, each with an invite of
  // their own, and relays everyone's ticcmds (a star: d_net.c's arbitrator, with
  // the host as the hub). Everyone walks, the four games agree while all of them
  // fire, a chat to one player reaches only them, and a guest leaving stops it all
  await host.evaluate(() => document.getElementById('net-leave').click());
  await until(host, () => !window.doom.net);
  const g3 = await open('guest 3');
  const g4 = await open('guest 4');
  const four = [host, guest, g3, g4];
  await host.selectOption('#net-save', '-1');
  await host.selectOption('#net-mode', '0');
  // (-nomonsters: nothing but the guests' own keys moves anyone in this one)
  await host.evaluate(() => { for (const [o, on] of [['nomonsters', true], ['respawn', false], ['fast', false]]) document.getElementById(`net-${o}`).checked = on; });
  const join = (g, n) => handshake(host, g, n);
  for (const [g, n] of [[guest, 2], [g3, 3], [g4, 4]]) await join(g, n);
  await host.evaluate(() => document.getElementById('net-start').click());
  for (const pg of four) await until(pg, () => window.doom.net?.tic > 10 && window.doom.screen === 'level' && !window.doom.melting);
  const roles = await Promise.all(four.map((pg) => pg.evaluate(async () => ({
    net: window.doom.net,
    view: (await window.doom.sql('SELECT g.players, v.player_id FROM game g CROSS JOIN viewcfg v'))[0],
  }))));
  assert(roles.every((r, i) => r.net.me === i + 1 && r.net.players === 4 && r.view.PLAYERS === 4 && r.view.PLAYER_ID === i + 1),
    'four players: the host and three guests, each in E1M1 through their own player\'s eyes (1, 2, 3, 4)');

  // each guest walks: on the host's screen their player moves, no one else's
  const walkAs = async (pg, pid, far = 32) => {
    const from = (await players(host))[pid - 1];
    let moved = 0;
    for (const key of ['KeyW', 'KeyS']) {
      await pg.keyboard.down(key);
      for (let i = 0; i < (key === 'KeyW' ? 20 : 150) && moved <= far; i++) {
        await pg.waitForTimeout(200);
        const at = (await players(host))[pid - 1];
        moved = Math.hypot(at.X - from.X, at.Y - from.Y);
      }
      await pg.keyboard.up(key);
      if (moved > far) break;
    }
    return moved;
  };
  // (where each page stands, when a wait below gives up)
  const dump4 = () => Promise.all(four.map((pg) => pg.evaluate(() => ({ me: window.doom.net?.me, error: window.doom.net?.error, tic: window.doom.net?.tic,
    status: document.getElementById('net-status').textContent, msg: window.doom.message, screen: window.doom.screen, chat: window.doom.chat,
    focus: document.activeElement?.id || document.activeElement?.tagName, menu: window.doom.menu.active }))));
  const until4 = (pg, fn, arg, timeout) => until(pg, fn, arg, timeout).catch(async (e) => { console.log(JSON.stringify(await dump4())); throw e; });
  const walked = [];
  for (const [pg, pid] of [[guest, 2], [g3, 3], [g4, 4]]) {
    // (the last one to walk comes to a stop first: the commands it had queued ahead in the
    // lockstep, then P_XYMovement's friction. Counted in the host's tics: four engines on
    // one machine can stall the game for longer than any fixed wait)
    for (let i = 0, prev = ''; i < 30; i++) {
      const now = JSON.stringify(await players(host));
      if (now === prev) break;
      prev = now;
      const t = await host.evaluate(() => window.doom.net.tic);
      for (let k = 0; k < 300 && (await host.evaluate(() => window.doom.net.tic)) < t + 20; k++) await host.waitForTimeout(50);
    }
    const before4 = await players(host);
    // (out of the Co-op panel's boxes, and no click on the screen: in Firefox that takes
    // pointer lock, and losing it later opens the menu, which would take the chat's keys)
    await pg.evaluate(() => document.activeElement?.blur());
    const m = await walkAs(pg, pid);
    const after4 = await players(host);
    const shifted = after4.map((q, i) => (i === pid - 1 || (q.X === before4[i].X && q.Y === before4[i].Y) ? null : `${i + 1} by ${Math.hypot(q.X - before4[i].X, q.Y - before4[i].Y).toFixed(0)}`)).filter(Boolean);
    walked.push({ pid, m, shifted, ok: m > 16 && shifted.length === 0 });   // (four starts close together: one can be in another's way)
  }
  assert(walked.every((w) => w.ok), `each guest's W moves their own player on the host's screen (${walked.map((w) => `${w.pid}: ${w.m.toFixed(0)}${w.shifted.length ? `, and ${w.shifted.join(', ')}` : ''}`).join('; ')}), and no one else`);

  // the four games at the same tic: the next checksum all four have made
  const agree4 = async (pages = four) => {
    const after = Math.max(...await Promise.all(pages.map((pg) => pg.evaluate(() => window.doom.net.tic))));
    for (let i = 0; i < 600; i++) {
      const sums = await Promise.all(pages.map((pg) => pg.evaluate(() => window.doom.net.sums)));
      const t = Object.keys(sums[0]).map(Number).find((k) => k > after && sums.every((x) => k in x));
      if (t !== undefined) return { tic: t, same: sums.every((x) => x[t] === sums[0][t]) };
      await host.waitForTimeout(100);
    }
    return { tic: null, same: false };
  };
  const tic4 = async () => Math.min(...await Promise.all(four.map((pg) => pg.evaluate(() => window.doom.net.tic))));
  const from4 = await tic4();
  for (const pg of four) await pg.keyboard.down('ControlLeft');
  for (let i = 0; i < 1200 && (await tic4()) < from4 + 140; i++) await host.waitForTimeout(100);
  for (const pg of four) await pg.keyboard.up('ControlLeft');
  const same4 = await agree4();
  const errs4 = await Promise.all(four.map((pg) => pg.evaluate(() => window.doom.net.error)));
  assert(same4.same && errs4.every((e) => !e) && (await tic4()) >= from4 + 140,
    `140 tics with all four firing, and the four games agree at tic ${same4.tic}`);

  // with more than two, a chat goes to one player: player 3 presses G (green, player 1)
  await g3.keyboard.press('g');
  await g3.keyboard.type('to one');
  await g3.keyboard.press('Enter');
  await until4(host, () => /TO ONE/.test(window.doom.message ?? ''), null, 30000);
  await host.waitForTimeout(1000);
  const heard4 = await Promise.all(four.map((pg) => pg.evaluate(() => window.doom.message ?? '')));
  assert(/TO ONE$/.test(heard4[0]) && heard4[0] !== 'TO ONE' && heard4[2] === 'TO ONE' && !/TO ONE/.test(heard4[1]) && !/TO ONE/.test(heard4[3]),
    `player 3's G sends to player 1 alone: "${heard4[0]}" on the host's screen, its own line on player 3's, nothing on 2's or 4's`);
  const chat4 = await agree4();
  assert(chat4.same, `…and the games still agree (tic ${chat4.tic})`);

  // player 4 leaves: the other three play on without them, each told so, and still agree
  await g4.evaluate(() => document.getElementById('net-leave').click());
  for (const pg of [host, guest, g3]) await until4(pg, () => /Out of it: player 4/.test(document.getElementById('net-status').textContent), null, 30000);
  const three = await agree4([host, guest, g3]);
  const errs3 = await Promise.all([host, guest, g3].map((pg) => pg.evaluate(() => window.doom.net.error)));
  assert(three.same && errs3.every((e) => !e),
    `player 4 leaves: the other three play on, each told player 4 is out, and the three games agree at tic ${three.tic}`);

  // the guests are linked to each other as well (the host passed their codes along), so when the
  // host leaves, player 2 – the lowest still in – takes over, and players 2 and 3 play on in step
  const meshed = await Promise.all([guest, g3].map((pg) => pg.evaluate(() => window.doom.net.links)));
  await host.evaluate(() => document.getElementById('net-leave').click());
  for (const pg of [guest, g3]) await until4(pg, () => window.doom.net?.host === 2 && /Out of it: player 1/.test(document.getElementById('net-status').textContent), null, 60000);
  const two = await agree4([guest, g3]);
  const after2 = await Promise.all([guest, g3].map((pg) => pg.evaluate(() => ({ net: window.doom.net, panel: document.getElementById('net-status').textContent }))));
  assert(meshed[0].includes(3) && meshed[1].includes(2) && two.same && after2.every((x) => !x.net.error && x.net.host === 2)
      && /\(the host\)/.test(after2[0].panel) && /player 2 the host/.test(after2[1].panel),
    `the guests are linked to each other too (player 2 to ${meshed[0]}, player 3 to ${meshed[1]}): the host leaves, player 2 takes over, and players 2 and 3 agree at tic ${two.tic}`);
  // …and player 2, the host now, lets player 1 back in: the old host's page joins as a guest
  await until4(guest, () => /player 1 back/.test(document.getElementById('net-host').textContent) && !document.getElementById('net-host').disabled, null, 30000);
  await guest.evaluate(() => document.getElementById('net-host').click());
  await until4(guest, () => document.getElementById('net-out').value.length > 50);
  await host.evaluate(() => document.getElementById('net-join').click());
  await host.fill('#net-in', await value(guest, 'net-out'));
  await host.evaluate(() => document.getElementById('net-connect').click());
  await until4(host, () => document.getElementById('net-out').value.length > 50);
  await guest.fill('#net-in', await value(host, 'net-out'));
  await guest.evaluate(() => document.getElementById('net-connect').click());
  await until4(host, () => window.doom.net && !window.doom.net.error && window.doom.net.me === 1 && window.doom.screen === 'level' && window.doom.settled, null, 120000);
  for (const pg of [host, g3]) await until4(pg, () => window.doom.net?.links.includes(3) || window.doom.net?.links.includes(1), null, 60000).catch(() => {});
  const back1 = await agree4([guest, g3, host]);
  const roles1 = await Promise.all([host, guest, g3].map((pg) => pg.evaluate(() => window.doom.net)));
  assert(back1.same && roles1.every((r) => !r.error && r.host === 2) && roles1[0].me === 1 && roles1[0].links.includes(3),
    `…and lets player 1 back in, as a guest now: the three agree at tic ${back1.tic}, player 2 the host for all of them, player 1 linked to player 3 too`);

  // the relay (worker/relay.js, here its local stand-in): the host's invite becomes a
  // six-letter room code, the guest joins with just that, the reply goes back through
  // the relay with no one pasting it, and the two play in step
  for (const pg of [g4, g3, guest, host]) await pg.evaluate(() => document.getElementById('net-leave').click()).catch(() => {});
  const relay = await startRelay();
  const rh = await open('relay host', `?relay=${relay.url}`);
  const rg = await open('relay guest', `?relay=${relay.url}`);
  await rh.evaluate(() => document.getElementById('net-host').click());
  await until(rh, () => /^[A-Z2-9]{6}$/.test(document.getElementById('net-out').value), null, 30000);
  const roomCode = await value(rh, 'net-out');
  await rg.evaluate(() => document.getElementById('net-join').click());
  await rg.fill('#net-in', roomCode.toLowerCase().replace(/(...)/, '$1-'));   // (as someone might type it)
  await rg.evaluate(() => document.getElementById('net-connect').click());
  await until(rh, () => /^2 players/.test(document.getElementById('net-status').textContent), null, 120000);
  await until(rg, () => /^Connected/.test(document.getElementById('net-status').textContent), null, 120000);
  const shown = await Promise.all([rh, rg].map((pg) => pg.evaluate(() => ({ out: document.getElementById('net-out').value, relay: document.getElementById('net-relay').value }))));
  assert(shown.every((x) => x.relay === relay.url) && shown[1].out === '',
    `with a relay: the host's invite is room ${roomCode}, the guest joins with just that ("${roomCode.toLowerCase().replace(/(...)/, '$1-')}" as typed), and nobody pastes a reply`);
  await rh.evaluate(() => document.getElementById('net-start').click());
  for (const pg of [rh, rg]) await until(pg, () => window.doom.net?.tic > 10 && window.doom.screen === 'level' && !window.doom.melting);
  const rsums = async () => {
    const after = Math.max(...await Promise.all([rh, rg].map((pg) => pg.evaluate(() => window.doom.net.tic))));
    for (let i = 0; i < 300; i++) {
      const sums = await Promise.all([rh, rg].map((pg) => pg.evaluate(() => window.doom.net.sums)));
      const t = Object.keys(sums[0]).map(Number).find((k) => k > after && k in sums[1]);
      if (t !== undefined) return { tic: t, same: sums[0][t] === sums[1][t] };
      await rh.waitForTimeout(100);
    }
    return { tic: null, same: false };
  };
  const rs = await rsums();
  assert(rs.same, `…and the two play in step (their checksums agree at tic ${rs.tic})`);
  const second = await fetch(`${relay.url}/room/${roomCode}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'x' }) })
    .then(async (r) => `${r.status} ${(await r.json()).error}`);
  await rg.evaluate(() => document.getElementById('net-leave').click());
  await relay.close();
  assert(/^409 someone has already joined/.test(second), `the room takes one guest: another's reply is turned away ("${second}")`);
} catch (err) {
  console.error(err);
  failures++;
} finally {
  await browser.close();
  server.kill();
}
assert(!errors.length, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
if (stacks.length) console.log(`where they came from:\n${stacks.join('\n')}`);
if (failures) {
  console.log(`${failures} failure(s)`);
  process.exit(1);
}
console.log('co-op ok');
