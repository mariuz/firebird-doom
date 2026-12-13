// netgame-test.mjs – a co-op game for two in Firebird, without a network: both
// players' ticcmds go into TICCMD and NET_TIC runs the tic, as every peer of a
// netgame does. Each player moves, picks up, gets hurt, kills and respawns on
// their own; monsters go after whichever player they see; and the same two
// command streams from the same start give the same game.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FirebirdBrowser, DirectTransport } from 'firebird-wasm/browser';
import { Wad } from '../src/wad.js';
import { createSchema, loadResources, loadMap } from '../src/loader.js';
import { captureGame } from '../src/savegame.js';
import { Lockstep, connectionReport } from '../src/net.js';
import { Chat, chatStrings, HU_BROADCAST } from '../src/chat.js';
import { TRANSLATIONS } from '../src/renderer.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = Object.fromEntries(['schema', 'game', 'render'].map((n) => [n, fs.readFileSync(path.join(root, `sql/${n}.sql`), 'utf8')]));
const db = new FirebirdBrowser('memory://net', { transport: new DirectTransport({ threads: false }) });
await createSchema(db, sql);
const wad = new Wad(fs.readFileSync(process.env.WAD ?? path.join(root, 'public/wads/freedoom1.wad')));
const res = await loadResources(db, wad);
const map = wad.mapNames()[0];

let failures = 0;
const assert = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) failures++; };
const one = async (q) => (await db.query(q)).rows[0];
const all = async (q) => (await db.query(q)).rows;
const IDLE = [0, 0, 0, 0, 0, 0, 0];

/** one netgame tic: CMDS[player-1] = [fwd, side, turn, fire, use, weapon, run]; the HUD of player ME */
async function tic(cmds, me = 1) {
  await db.exec(`UPDATE viewcfg SET player_id = ${me} WHERE id = 1`);
  await db.query(`EXECUTE BLOCK AS BEGIN
    DELETE FROM ticcmd;
    ${cmds.map((c, i) => `INSERT INTO ticcmd (player_id, fwd, side, turn, fire, use_key, weapon_sel, run) VALUES (${i + 1}, ${c.join(', ')});`).join('\n')}
  END`);
  return (await db.query('SELECT * FROM net_tic')).rows[0];
}
const thing = (pid) => one(`SELECT t.id, t.x, t.y, t.z, t.angle FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = ${pid}`);
// (DOOM picks things up only as a player moves, in P_TryMove's PIT_CheckThing: a player it's put
// down beside gets 1/65536 of a unit of momentum, so the next tic touches it)
const spawn = async (type, x, y) => (await one(`EXECUTE BLOCK RETURNS (id INTEGER) AS BEGIN
    EXECUTE PROCEDURE spawn_thing(${type}, ${x}, ${y}, NULL, 0) RETURNING_VALUES id;
    UPDATE things SET momx = momx + 1 / 65536e0 WHERE kind = 'player' AND ABS(x - ${x}) < 64 AND ABS(y - ${y}) < 64;
    SUSPEND; END`)).ID;

// ── two players on the map ──
await loadMap(db, wad, res, map, { skill: 3, players: 2 });
const rows = await all('SELECT p.id, p.thing_id, p.health, p.bullets FROM player p ORDER BY p.id');
const starts = await all('SELECT ttype, x, y FROM map_things WHERE ttype IN (1, 2) ORDER BY ttype');
const p1 = await thing(1);
const p2 = await thing(2);
assert(rows.length === 2 && p1.ID !== p2.ID && starts.length === 2 && p2.X === starts[1].X && p2.Y === starts[1].Y,
  `${map}, a netgame for two: two players, each at their own start (P_SpawnPlayer)`);
const solo = (await one('SELECT COUNT(*) n FROM map_things m WHERE BIN_AND(m.flags, 16) <> 0 AND BIN_AND(m.flags, 2) <> 0')).N;
const net = (await one('SELECT COUNT(*) n FROM things t JOIN map_things m ON m.x = t.x AND m.y = t.y AND m.ttype = t.thing_type WHERE BIN_AND(m.flags, 16) <> 0')).N;
assert(solo === 0 || net > 0, `the multiplayer-only things are there in a netgame (${net} of them)`);

// each moves on their own command
for (let i = 0; i < 10; i++) await tic([IDLE, [1, 0, 0, 0, 0, 0, 0]]);
const q1 = await thing(1);
const q2 = await thing(2);
assert(q1.X === p1.X && q1.Y === p1.Y && Math.hypot(q2.X - p2.X, q2.Y - p2.Y) > 20,
  `player 2 walks on their ticcmd (${Math.hypot(q2.X - p2.X, q2.Y - p2.Y).toFixed(0)} units), player 1 stays put`);
for (let i = 0; i < 35; i++) await tic([IDLE, IDLE]);         // (friction: player 2 comes to a stop)
const hud2 = await tic([IDLE, IDLE], 2);
const at2 = await thing(2);
const hud1 = await tic([IDLE, IDLE], 1);
const q2b = await thing(2);
assert(hud2.PX === at2.X && hud2.PY === at2.Y && hud1.PX === q1.X && hud1.PY === q1.Y,
  "NET_TIC's HUD is VIEWCFG.PLAYER_ID's: each browser sees its own player");

// a pickup is the picker's, and so is its sound
await db.exec('UPDATE player SET health = 50');
await spawn(2012, q2b.X, q2b.Y);                       // a medikit under player 2
await tic([IDLE, IDLE]);
const h = await all('SELECT id, health, items FROM player ORDER BY id');
const ps = await one("SELECT FIRST 1 listener FROM sound_events WHERE sound = 'DSITEMUP' ORDER BY id DESC");
assert(h[0].HEALTH === 50 && h[1].HEALTH === 75 && ps?.LISTENER === 2, `player 2's medikit heals player 2 (${h[1].HEALTH}) and is heard only by player 2`);

// damage lands on the player hit
await db.exec('UPDATE player SET health = 100');
await db.exec(`EXECUTE PROCEDURE damage_player(30, NULL, 2)`);
const d = await all('SELECT health, damage_count FROM player ORDER BY id');
assert(d[0].HEALTH === 100 && d[1].HEALTH === 70 && d[1].DAMAGE_COUNT > 0, 'damage_player hurts the player it names, and only them');

// a monster goes after the player it sees (P_LookForPlayers): an imp in front of player 2 only
const ang2 = q2b.ANGLE;
const ix = q2b.X + Math.cos(ang2) * 200;
const iy = q2b.Y + Math.sin(ang2) * 200;
const imp = await spawn(3001, ix, iy);
await db.exec(`UPDATE things SET angle = ${ang2 + Math.PI}, st = 'idle', reaction = 0 WHERE id = ${imp}`);
await db.exec('UPDATE sectors SET sound_heard = 0');
let woke = null;
for (let i = 0; i < 24 && !woke; i++) {
  await tic([IDLE, IDLE]);
  const r = await one(`SELECT st, tplayer FROM things WHERE id = ${imp}`);
  if (r.ST !== 'idle') woke = r;
}
const sees1 = (await one(`SELECT check_sight(${ix}, ${iy}, 40, ${q1.X}, ${q1.Y}, 41) s FROM rdb$database`)).S;
assert(woke && (woke.TPLAYER === 2 || sees1 === 1), `the imp wakes and goes after player ${woke?.TPLAYER} (the one it can see${sees1 ? '; it sees player 1 too' : ''})`);
// player 2's gunfire kills it: player 2's kill
await db.exec(`UPDATE things SET hp = 1 WHERE id = ${imp}`);
const k0 = await all('SELECT kills FROM player ORDER BY id');
await db.exec(`EXECUTE PROCEDURE damage_thing(${imp}, 10, ${q2b.ID})`);
const k1 = await all('SELECT kills FROM player ORDER BY id');
assert(k1[1].KILLS === k0[1].KILLS + 1 && k1[0].KILLS === k0[0].KILLS, "P_KillMobj: player 2's kill counts for player 2");
await db.exec('UPDATE sectors SET sound_heard = 0');

// death and G_DoReborn: dead player 2 presses use and comes back at their start, the body left behind
await db.exec(`UPDATE player SET kills = 3, bullets = 120, has_shotgun = 1, keycards = 1 WHERE id = 2`);
await db.exec(`EXECUTE PROCEDURE damage_player(1000, NULL, 2)`);
for (let i = 0; i < 4; i++) await tic([IDLE, IDLE]);
const dead = await one('SELECT dead, thing_id FROM player WHERE id = 2');
await tic([IDLE, [0, 0, 0, 0, 1, 0, 0]]);   // (PST_REBORN…)
await tic([IDLE, IDLE]);                    // (…and G_DoReborn at the start of the next tic)
const back = await one('SELECT p.dead, p.thing_id, p.health, p.bullets, p.has_shotgun, p.keycards, p.kills, t.x, t.y FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 2');
const body = await one(`SELECT kind, st FROM things WHERE id = ${dead.THING_ID}`);
const exitKind = (await one('SELECT exit_kind FROM game')).EXIT_KIND;
assert(dead.DEAD === 1 && back.DEAD === 0 && back.THING_ID !== dead.THING_ID && back.X === starts[1].X && back.Y === starts[1].Y
    && back.HEALTH === 100 && back.BULLETS === 50 && back.HAS_SHOTGUN === 0 && back.KEYCARDS === 0 && back.KILLS === 3
    && body.KIND === 'decor' && exitKind === 0,
  'dead player 2 presses use: back at their start with the pistol and 50 bullets, kills kept, the body left behind, the level goes on');

// how player 2 looks to player 1 (S_PLAY…, in player 2's colours): player 2 put in front of
// player 1, facing away
{
  const me = await thing(1);
  const other = (await thing(2)).ID;
  await db.exec(`UPDATE things SET x = ${me.X + Math.cos(me.ANGLE) * 160}, y = ${me.Y + Math.sin(me.ANGLE) * 160},
    angle = ${me.ANGLE}, momx = 0, momy = 0 WHERE id = ${other}`);
  const look = async () => one(`SELECT TRIM((SELECT s.frame FROM states s WHERE s.id = t.state)) frame, t.translation, (SELECT FIRST 1 s.tr FROM frame_sprites s WHERE s.id = t.id) tr,
    (SELECT FIRST 1 sf.sprite || sf.frame FROM frame_sprites s JOIN sprite_frames sf ON sf.lump = s.lump WHERE s.id = t.id) pic
    FROM things t WHERE t.id = ${other}`);
  await tic([IDLE, IDLE]);
  const stand = await look();
  const p1tr = (await one('SELECT t.translation FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 1')).TRANSLATION;
  assert(stand.FRAME === 'A' && stand.PIC === 'PLAYA' && stand.TR === 1 && p1tr === 0,
    `standing, player 2 is PLAYA to player 1, drawn through translation ${stand.TR} (indigo; player 1's is ${p1tr}, green)`);
  const seen = new Set();
  for (let i = 0; i < 16; i++) { await tic([IDLE, [1, 0, 0, 0, 0, 0, 0]]); seen.add((await look()).FRAME); }
  for (let i = 0; i < 70; i++) await tic([IDLE, IDLE]);   // (friction: until it's slower than STOPSPEED)
  const stopped = (await look()).FRAME;
  assert([...seen].every((f) => 'ABCD'.includes(f)) && seen.size === 4 && stopped === 'A',
    `running, player 2 goes through ${[...seen].sort().join('')} (S_PLAY_RUN1–4), and stands (A) once stopped`);
  // (the pistol: P_FireWeapon's S_PLAY_ATK1 at the trigger, A_FirePistol's S_PLAY_ATK2 4 tics on for
  // 6, then ATK1 again until the pistol is ready, 19 tics after the trigger: A_WeaponReady's S_PLAY)
  await tic([IDLE, [0, 0, 0, 1, 0, 0, 0]]);
  const shot = (await look()).FRAME;
  for (let i = 0; i < 5; i++) await tic([IDLE, IDLE]);
  const flash = (await look()).FRAME;
  for (let i = 0; i < 6; i++) await tic([IDLE, IDLE]);
  const after = (await look()).FRAME;
  for (let i = 0; i < 10; i++) await tic([IDLE, IDLE]);
  const done = (await look()).FRAME;
  assert(shot === 'E' && flash === 'F' && after === 'E' && done === 'A',
    `a shot: ${shot} (S_PLAY_ATK1), ${flash} as the pistol fires (S_PLAY_ATK2), ${after} again, then ${done}`);
  await db.exec('EXECUTE PROCEDURE damage_player(5, NULL, 2)');
  const pain = (await look()).FRAME;
  for (let i = 0; i < 9; i++) await tic([IDLE, IDLE]);
  assert(pain === 'G' && (await look()).FRAME === 'A', `hurt: ${pain} (S_PLAY_PAIN), then A again`);
  await db.exec('UPDATE player SET armor = 0, health = 100 WHERE id = 2');
  await db.exec('EXECUTE PROCEDURE damage_player(110, NULL, 2)');
  const dying = (await look()).FRAME;
  for (let i = 0; i < 80; i++) await tic([IDLE, IDLE]);
  const dead2 = (await look()).FRAME;
  // (P_DeathThink sees use: PST_REBORN; G_DoReborn brings them back at the start of the next tic)
  await tic([IDLE, [0, 0, 0, 0, 1, 0, 0]]);
  const waiting = (await one('SELECT dead FROM player WHERE id = 2')).DEAD;
  await tic([IDLE, IDLE]);
  const body = await one(`SELECT kind, TRIM((SELECT s.frame FROM states s WHERE s.id = things.state)) frame, translation FROM things WHERE id = ${other}`);
  const reborn = await one('SELECT TRIM((SELECT s.frame FROM states s WHERE s.id = t.state)) frame, t.translation FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 2');
  assert(dying === 'H' && dead2 === 'N' && waiting === 2 && body.KIND === 'decor' && body.FRAME === 'N' && body.TRANSLATION === 1
    && reborn.FRAME === 'A' && reborn.TRANSLATION === 1,
    `killed: ${dying}…${dead2} (S_PLAY_DIE1–7); use, and the next tic (G_DoReborn) player 2 comes back indigo, the body staying behind, indigo`);
  await db.exec(`UPDATE things SET x = ${me.X + Math.cos(me.ANGLE) * 160}, y = ${me.Y + Math.sin(me.ANGLE) * 160} WHERE id = ${(await thing(2)).ID}`);
  await db.exec('UPDATE player SET armor = 0, health = 100 WHERE id = 2');
  await db.exec('EXECUTE PROCEDURE damage_player(250, NULL, 2)');
  const gib = (await one(`SELECT TRIM((SELECT s.frame FROM states s WHERE s.id = t.state)) frame FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 2`)).FRAME;
  for (let i = 0; i < 60; i++) await tic([IDLE, IDLE]);
  const gibbed = (await one(`SELECT TRIM((SELECT s.frame FROM states s WHERE s.id = t.state)) frame FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 2`)).FRAME;
  await tic([IDLE, [0, 0, 0, 0, 1, 0, 0]]);
  await tic([IDLE, IDLE]);
  assert(gib === 'O' && gibbed === 'W', `below -100 health: ${gib}…${gibbed} (S_PLAY_XDIE1–9)`);
}
// R_InitTranslationTables: the green ramp, and only it, becomes indigo, brown or red
assert(TRANSLATIONS.length === 3 && TRANSLATIONS[0][0x70] === 0x60 && TRANSLATIONS[1][0x7f] === 0x4f
  && TRANSLATIONS[2][0x75] === 0x25 && TRANSLATIONS[0][0x6f] === 0x6f && TRANSLATIONS[2][0x80] === 0x80,
  'the translation tables: 0x70–0x7F to 0x60, 0x40 and 0x20 for players 2, 3 and 4');

// determinism: the same start and the same two command streams, the same game
let s = 3;
const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
const stream = Array.from({ length: 120 }, () => [0, 1].map(() => [rnd() < 0.7 ? 1 : 0, rnd() < 0.2 ? 1 : 0, (rnd() - 0.5) * 0.2, rnd() < 0.2 ? 1 : 0, rnd() < 0.05 ? 1 : 0, 0, rnd() < 0.3 ? 1 : 0]));
async function play() {
  await loadMap(db, wad, res, map, { skill: 4, players: 2, seed: 777 });   // (the seed before the map: INIT_MAP draws on it)
  await db.exec('UPDATE player SET health = 100000');
  for (const c of stream) await tic(c);
  return JSON.stringify((await captureGame(db)).tables);
}
const a = await play();
const b = await play();
assert(a === b, `two players' 120 tics of commands, played twice from the same start, give the same game, row for row`);

// ── two peers in lockstep (net.js), each with its own Firebird, linked by a
// pretend network that delivers messages late and out of step with each other ──
{
  const db2 = new FirebirdBrowser('memory://net-peer2', { transport: new DirectTransport({ threads: false }) });
  await createSchema(db2, sql);
  const res2 = await loadResources(db2, wad);
  const peers = [{ db, me: 1 }, { db: db2, me: 2 }];
  for (const p of peers) {
    await loadMap(p.db, wad, p.me === 1 ? res : res2, map, { skill: 4, players: 2, newGame: true, seed: 4321 });
    await p.db.exec('UPDATE player SET health = 100000');
    await p.db.exec(`UPDATE viewcfg SET player_id = ${p.me} WHERE id = 1`);
  }
  let rs = 11;
  const r = () => ((rs = (rs * 48271) % 2147483647) / 2147483647);
  const wire = [];                                       // in flight: { at, to, from, m }
  let clock = 0;
  const sender = (from) => (to, m) => {
    for (const t of to === 'all' ? peers.map((p) => p.me).filter((x) => x !== from) : [to]) {
      wire.push({ at: clock + 1 + Math.floor(r() * 6), to: t, from, m: JSON.parse(JSON.stringify(m)) });
    }
  };
  for (const p of peers) p.ls = new Lockstep({ me: p.me, players: 2, send: sender(p.me), delay: 3 });
  const ran = { 1: 0, 2: 0 };
  let stalled = 0;
  for (clock = 1; clock <= 400 && Math.min(ran[1], ran[2]) < 200; clock++) {
    for (const w of wire.filter((x) => x.at <= clock)) peers[w.to - 1].ls.receive(w.from, w.m);
    wire.splice(0, wire.length, ...wire.filter((x) => x.at > clock));
    for (const p of peers) {
      // player 2 goes quiet for a while: nobody may run ahead without its commands
      const quiet = p.me === 2 && clock > 50 && clock < 80;
      if (!quiet && p.ls.canSubmit() && p.ls.submitted < 200) {
        p.ls.submit([r() < 0.7 ? 1 : 0, r() < 0.2 ? 1 : 0, (r() - 0.5) * 0.2, r() < 0.2 ? 1 : 0, 0, 0, r() < 0.3 ? 1 : 0]);
      }
      for (let t = p.ls.take(); t; t = p.ls.take()) {
        await p.db.query(`EXECUTE BLOCK AS BEGIN DELETE FROM ticcmd;
          ${t.cmds.map((c, i) => `INSERT INTO ticcmd (player_id, fwd, side, turn, fire, use_key, weapon_sel, run) VALUES (${i + 1}, ${c.join(', ')});`).join('\n')} END`);
        await p.db.query('SELECT * FROM net_tic');
        ran[p.me] = t.tic;
        if (t.tic % 35 === 0) p.ls.report(t.tic, (await p.db.query('SELECT csum FROM net_checksum')).rows[0].CSUM);
      }
      if (clock === 79 && p.me === 1) stalled = ran[1];
    }
  }
  const snap = async (d) => JSON.stringify((await captureGame(d)).tables);
  const [s1, s2] = [await snap(db), await snap(db2)];
  assert(ran[1] === 200 && ran[2] === 200 && s1 === s2 && !peers[0].ls.error,
    `two peers in lockstep over a late, jittery link run the same ${ran[1]} tics into the same game, row for row`);
  assert(stalled <= 50 + 3 + 12, `while player 2 is silent the host doesn't run ahead of it (it stopped at tic ${stalled})`);
  // a peer whose game differs is caught at the next checksum
  await db2.exec(`UPDATE things SET x = x + 1 WHERE id = (SELECT MIN(id) FROM things WHERE kind = 'monster')`);
  for (let k = 0; k < 40; k++) {
    for (const p of peers) {
      if (p.ls.canSubmit()) p.ls.submit([0, 0, 0, 0, 0, 0, 0]);
      for (const w of wire.splice(0)) peers[w.to - 1].ls.receive(w.from, w.m);
      for (let t = p.ls.take(); t; t = p.ls.take()) {
        await p.db.query('SELECT * FROM net_tic');
        if (t.tic % 35 === 0) p.ls.report(t.tic, (await p.db.query('SELECT csum FROM net_checksum')).rows[0].CSUM);
      }
    }
  }
  for (const w of wire.splice(0)) peers[w.to - 1].ls.receive(w.from, w.m);
  assert(/out of sync/.test(peers[0].ls.error ?? '') && /out of sync/.test(peers[1].ls.error ?? ''),
    `a game that drifts apart is caught by the checksum, on both sides: "${peers[0].ls.error}"`);
  await db2.close();
  await db.exec('UPDATE viewcfg SET player_id = 1 WHERE id = 1');
}

// four peers through the host (a star): every guest's commands reach the others only by
// the host's tics, so all four run the same tics with the same commands; a guest who goes is
// dropped and the rest play on, and they can come back
{
  const wire4 = [];
  const peers4 = [1, 2, 3, 4].map((me) => ({ me, ran: [] }));
  for (const p of peers4) {
    p.ls = new Lockstep({ me: p.me, players: 4, delay: 3,
      send: (to, m) => { for (const t of to === 'all' ? [2, 3, 4] : [to]) wire4.push({ from: p.me, to: t, m: JSON.parse(JSON.stringify(m)) }); } });
  }
  for (let clock = 0; clock < 400 && Math.min(...peers4.map((p) => p.ran.length)) < 100; clock++) {
    for (const w of wire4.splice(0)) peers4[w.to - 1].ls.receive(w.from, w.m);
    for (const p of peers4) {
      if (p.ls.canSubmit() && p.ls.submitted < 120 && (p.me + clock) % 3) p.ls.submit([p.me, clock % 2, 0, 0, 0, 0, 0]);   // (each at its own pace)
      for (let t = p.ls.take(); t; t = p.ls.take()) p.ran.push(JSON.stringify(t));
    }
  }
  const n = Math.min(...peers4.map((p) => p.ran.length));
  const same = peers4.every((p) => p.ran.slice(0, n).join() === peers4[0].ran.slice(0, n).join());
  const everyone = peers4[0].ran.slice(3, n).every((t) => JSON.parse(t).cmds.map((c) => c[0]).join() === '1,2,3,4');
  assert(n >= 100 && same && everyone, `four peers through the host run the same ${n} tics, each with all four players' commands`);
  // player 4 leaves (leaveNet's goodbye): the host drops them, and the other three play on, every
  // tic from then on with player 4's command null – out of the game – the same on all three
  const pump = (alive) => {
    for (const w of wire4.splice(0)) if (alive.includes(w.to) && alive.includes(w.from)) peers4[w.to - 1].ls.receive(w.from, w.m);
  };
  const run = (alive, clocks, upto) => {
    for (let clock = 0; clock < clocks; clock++) {
      pump(alive);
      for (const p of peers4.filter((q) => alive.includes(q.me))) {
        if (p.ls.canSubmit() && p.ls.submitted < upto && (p.me + clock) % 3) p.ls.submit([p.me, clock % 2, 0, 0, 0, 0, 0]);
        for (let t = p.ls.take(); t; t = p.ls.take()) p.ran.push(JSON.stringify(t));
      }
    }
  };
  peers4[3].ls.send(1, { t: 'bye' });
  pump([1, 2, 3, 4]);   // (the goodbye arrives; from then on nothing to or from player 4)
  run([1, 2, 3], 400, 240);
  const after = (p) => p.ran.map((t) => JSON.parse(t)).filter((t) => t.tic > 125);
  const m3 = Math.min(...peers4.slice(0, 3).map((p) => after(p).length));
  const same3 = peers4.slice(0, 3).every((p) => JSON.stringify(after(p).slice(0, m3)) === JSON.stringify(after(peers4[0]).slice(0, m3)));
  const out4 = after(peers4[0]).slice(0, m3).every((t) => t.cmds[3] === null && t.cmds.slice(0, 3).every(Array.isArray));
  assert(m3 >= 60 && same3 && out4 && peers4.slice(0, 3).every((p) => !p.ls.error) && peers4[0].ls.out.has(4),
    `player 4 leaves: the host drops them and the other three play on, ${m3} more tics alike on all three, player 4's command null (out of the game)`);
  // …and comes back: the host holds its tics, runs every one it sent (the game it saves is of
  // that tic), and player 4 starts again from there – from the next tic everyone runs the same,
  // player 4's commands with the rest
  const host4 = peers4[0];
  host4.ls.hold = true;
  run([1, 2, 3], 50, 300);
  const T = host4.ls.broadcast;
  const back = { me: 4, ran: [] };
  back.ls = new Lockstep({ me: 4, players: 4, delay: 3, start: T,
    send: (to, m) => { for (const t of to === 'all' ? [2, 3, 4] : [to]) wire4.push({ from: 4, to: t, m: JSON.parse(JSON.stringify(m)) }); } });
  peers4[3] = back;
  host4.ls.rejoin(4);
  host4.ls.hold = false;
  host4.ls.flush();
  run([1, 2, 3, 4], 400, 400);
  const since = (p) => p.ran.map((t) => JSON.parse(t)).filter((t) => t.tic > T);
  const m4 = Math.min(...peers4.map((p) => since(p).length));
  const same4 = peers4.every((p) => JSON.stringify(since(p).slice(0, m4)) === JSON.stringify(since(host4).slice(0, m4)));
  const in4 = since(host4).slice(0, m4).every((t) => Array.isArray(t.cmds[3])) && since(back)[0]?.tic === T + 1;
  assert(m4 >= 60 && same4 && in4 && !host4.ls.out.has(4) && peers4.every((p) => !p.ls.error),
    `…and rejoins from tic ${T}: from the next tic on all four run the same ${m4} tics, player 4's commands among them`);
}

// the host goes (not vanilla: DOOM's game ended with its arbitrator): the lowest-numbered player
// still in takes over. Its last tic reached player 3 alone – the new host, player 2, and player 4
// never had it – so the takeover finds it with player 3 and sends it on, and the three run the
// same tics from there, player 1's command null; then player 1 comes back, under player 2
{
  const wire = [];
  const alive = new Set([1, 2, 3, 4]);
  const ps = [1, 2, 3, 4].map((me) => ({ me, ran: [] }));
  const lockstep = (me, opts = {}) => {
    const ls = new Lockstep({ me, players: 4, delay: 3, ...opts,
      send: (to, m) => { for (const t of to === 'all' ? [1, 2, 3, 4].filter((x) => x !== me) : [to]) wire.push({ from: me, to: t, m: JSON.parse(JSON.stringify(m)) }); } });
    ls.reachable = () => [...alive].filter((x) => x !== me);
    return ls;
  };
  for (const p of ps) p.ls = lockstep(p.me);
  const pump = (keep = () => true) => {
    for (const w of wire.splice(0)) if (alive.has(w.to) && alive.has(w.from) && keep(w)) ps[w.to - 1].ls.receive(w.from, w.m);
  };
  const go = (clocks, upto) => {
    for (let clock = 0; clock < clocks; clock++) {
      pump();
      for (const p of ps.filter((q) => alive.has(q.me))) {
        if (p.ls.canSubmit() && p.ls.submitted < upto && (p.me + clock) % 3) p.ls.submit([p.me, clock % 2, 0, 0, 0, 0, 0]);
        for (let t = p.ls.take(); t; t = p.ls.take()) p.ran.push(t);
      }
    }
  };
  go(200, 80);
  // (the guests' last commands in, and the host's next tics out – to player 3 alone)
  pump();
  ps[0].ls.submit([1, 0, 0, 0, 0, 0, 0]);
  for (const p of ps.slice(1)) p.ls.submit([p.me, 0, 0, 0, 0, 0, 0]);
  pump((w) => w.from !== 1 || w.to === 3);
  ps[0].ls.submit([1, 1, 0, 0, 0, 0, 0]);
  pump((w) => w.from !== 1 || w.to === 3);
  const had = ps.slice(1).map((p) => Math.max(...p.ls.got.keys()));
  alive.delete(1);
  // (player 2 notices first: the others hear from it before they've seen the host go)
  ps[1].ls.lost(1);
  go(400, 240);
  const from = Math.min(...ps.slice(1).map((p) => p.ran.length ? p.ran[0].tic : 0));
  const runs = ps.slice(1).map((p) => p.ran.filter((t) => t.tic > from));
  const n = Math.min(...runs.map((r) => r.length));
  const alike = runs.every((r) => JSON.stringify(r.slice(0, n)) === JSON.stringify(runs[0].slice(0, n)));
  const taken = Math.max(...had);
  const after = runs[0].filter((t) => t.tic > taken + 1);
  const hosts = ps.slice(1).map((p) => p.ls.hostId);
  assert(had[1] > had[0] && had[1] > had[2] && alike && n > taken + 60 && after.every((t) => t.cmds[0] === null && t.cmds.slice(1).every(Array.isArray))
      && runs.every((r) => r.some((t) => t.tic === taken)) && hosts.every((h) => h === 2) && ps.slice(1).every((p) => !p.ls.error),
    `the host goes, its last tic (${had[1]}) with player 3 alone (2 and 4 had ${had[0]}, ${had[2]}): player 2 takes over on all three (${hosts}), the tic reaches 2 and 4 through the takeover, and the three run the same ${n} tics, player 1's command null`);
  // player 1 back: the new host holds its tics, and player 1 starts from the tic after the last sent
  const host2 = ps[1];
  host2.ls.hold = true;
  go(50, 300);
  const T = host2.ls.broadcast;
  alive.add(1);
  ps[0] = { me: 1, ran: [] };
  ps[0].ls = lockstep(1, { start: T, host: 2 });
  host2.ls.rejoin(1);
  host2.ls.hold = false;
  host2.ls.flush();
  go(400, 420);
  const since = (p) => p.ran.filter((t) => t.tic > T);
  const m = Math.min(...ps.map((p) => since(p).length));
  const same = ps.every((p) => JSON.stringify(since(p).slice(0, m)) === JSON.stringify(since(host2).slice(0, m)));
  assert(m >= 60 && same && since(host2).slice(0, m).every((t) => Array.isArray(t.cmds[0])) && since(ps[0])[0]?.tic === T + 1 && ps.every((p) => !p.ls.error),
    `…and player 1 comes back under player 2, from tic ${T}: all four run the same ${m} tics, player 1's commands among them`);
  // the new host goes too: player 1, the lowest still in, takes over again; a goodbye this time
  const before = Math.max(...ps.map((p) => p.ls.executed));
  ps[1].ls.send('all', { t: 'bye' });
  pump();
  alive.delete(2);
  go(400, 600);
  const left = [0, 2, 3].map((i) => ps[i]);
  const tail = left.map((p) => p.ran.filter((t) => t.tic > before));
  const k = Math.min(...tail.map((r) => r.length));
  assert(k >= 60 && tail.every((r) => JSON.stringify(r.slice(0, k)) === JSON.stringify(tail[0].slice(0, k))) && left.every((p) => p.ls.hostId === 1 && !p.ls.error)
      && tail[0].slice(5, k).every((t) => t.cmds[1] === null),
    `…and when player 2 says goodbye, player 1 takes over again: the three run the same ${k} tics, player 2's command null`);
}

// a connection that never opened says where it had got to (connectionReport): ICE's states, and
// each side's candidates by type from its session description, mDNS host names counted
{
  const sdp = 'v=0\r\na=candidate:1 1 udp 2122260223 4f2c-11.local 50000 typ host generation 0\r\n'
    + 'a=candidate:2 1 udp 2122194687 192.168.1.4 50001 typ host generation 0\r\n'
    + 'a=candidate:3 1 udp 1686052607 203.0.113.5 50000 typ srflx raddr 0.0.0.0 rport 0\r\n'
    + 'a=candidate:4 1 udp 41885439 198.51.100.7 3478 typ relay raddr 203.0.113.5 rport 50000\r\n';
  const said = connectionReport({ iceConnectionState: 'checking', iceGatheringState: 'complete', connectionState: 'connecting',
    localDescription: { sdp }, remoteDescription: { sdp: 'v=0\r\n' } });
  assert(said === 'ICE checking, gathering complete, connection connecting; our candidates: 2 host (1 mDNS), 1 srflx, 1 relay; theirs: none',
    `a connection that never opened says where it had got to: "${said}"`);
}

// a player out of the game (no command this tic): out of PLAYERINGAME, not looked for
{
  await loadMap(db, wad, res, map, { skill: 3, players: 2 });
  await tic([IDLE, IDLE]);
  const in1 = await all('SELECT id, in_game FROM player ORDER BY id');
  await tic([IDLE]);   // (player 2 sends nothing: dropped)
  const in2 = await all('SELECT id, in_game FROM player ORDER BY id');
  // an imp beside player 2, facing them, looking at player 2 first; player 1 can't be seen (dead)
  const q2 = await thing(2);
  const imp = (await one(`EXECUTE BLOCK RETURNS (id INTEGER) AS BEGIN
      EXECUTE PROCEDURE spawn_thing(3001, ${q2.X + 64}, ${q2.Y}, NULL, ${Math.PI}) RETURNING_VALUES id; SUSPEND; END`)).ID;
  await db.exec(`UPDATE things SET lastlook = 1 WHERE id = ${imp}`);
  await db.exec('UPDATE player SET health = 0 WHERE id = 1');
  const look = async () => (await one(`EXECUTE BLOCK RETURNS (f SMALLINT) AS BEGIN EXECUTE PROCEDURE look_for_players(${imp}, 1) RETURNING_VALUES f; SUSPEND; END`)).F;
  const lookOut = await look();
  await db.exec('UPDATE player SET in_game = 1 WHERE id = 2');
  await db.exec(`UPDATE things SET lastlook = 1 WHERE id = ${imp}`);
  const lookIn = await look();
  await db.exec('UPDATE player SET health = 100 WHERE id = 1');
  assert(in1.every((r) => r.IN_GAME === 1) && in2[0].IN_GAME === 1 && in2[1].IN_GAME === 0 && lookOut === 0 && lookIn === 2,
    `a player with no command this tic is out of the game (in_game ${in2.map((r) => r.IN_GAME)}): P_LookForPlayers passes them by (${lookOut}), and finds them again once back (${lookIn})`);
  // the next level with player 2 out (G_DoLoadLevel, P_SpawnMapThing: playeringame): no body, and
  // no P_SpawnMobj draw for their start; PST_REBORN, so their first command brings them back at
  // their start (G_DoReborn, G_CheckSpot with no body), with a pistol
  const level = async (out) => {
    await db.exec(`UPDATE player SET in_game = ${out ? 0 : 1} WHERE id = 2`);
    await loadMap(db, wad, res, map, { skill: 3, players: 2, newGame: false, seed: 0 });
    return Number((await one('SELECT rng FROM game WHERE id = 1')).RNG);
  };
  const rngIn = await level(false);
  const rngOut = await level(true);
  const p2 = await one('SELECT thing_id, dead, in_game FROM player WHERE id = 2');
  const bodies = Number((await one("SELECT COUNT(*) n FROM things WHERE kind = 'player'")).N);
  await tic([IDLE]);
  const still = await one('SELECT thing_id, dead FROM player WHERE id = 2');
  await tic([IDLE, IDLE]);
  const back = await one('SELECT p.dead, p.in_game, p.weapon, p.health, t.x, t.y FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 2');
  const start2 = await one('SELECT FIRST 1 x, y FROM map_things WHERE ttype = 2 ORDER BY id DESC');
  assert(rngIn - rngOut === 1 && p2.THING_ID === null && p2.DEAD === 2 && bodies === 1 && still.THING_ID === null
    && back?.DEAD === 0 && back.IN_GAME === 1 && back.WEAPON === 2 && back.X === start2.X && back.Y === start2.Y,
    `a level loaded with player 2 out: no body (${bodies} player thing), one draw fewer (P_Random's index ${rngOut}, ${rngIn} with them in), and still none while they send nothing; their first command brings them in at their start with the pistol (${back && `${back.X}, ${back.Y}, weapon ${back.WEAPON}`})`);
}

// ── deathmatch ──
{
  const dmStarts = await all('SELECT x, y FROM map_things WHERE ttype = 11');
  const keysOnMap = (await one("SELECT COUNT(*) n FROM map_things m JOIN thing_types tt ON tt.thing_type = m.ttype WHERE tt.pickup = 'key'")).N;
  await loadMap(db, wad, res, map, { skill: 3, players: 2, deathmatch: 1 });
  await db.exec('UPDATE game SET rng = 99 WHERE id = 1');
  const at = await all('SELECT p.id, p.keycards, t.x, t.y FROM player p JOIN things t ON t.id = p.thing_id ORDER BY p.id');
  const onStart = (q) => dmStarts.some((d) => d.X === q.X && d.Y === q.Y);
  const keys = (await one("SELECT COUNT(*) n FROM things t JOIN thing_types tt ON tt.thing_type = t.thing_type WHERE tt.pickup = 'key'")).N;
  assert(dmStarts.length >= 4 && at.every(onStart) && !(at[0].X === at[1].X && at[0].Y === at[1].Y),
    `${map} deathmatch: both players on deathmatch starts (${dmStarts.length} of them), not the same one (G_DeathMatchSpawnPlayer)`);
  assert(keys === 0 && at.every((p) => p.KEYCARDS === 7),
    `no keys on the map (MF_NOTDMATCH, ${keysOnMap} left out), every card in each player's pocket (P_SpawnPlayer)`);
  const d2 = await thing(2);
  // P_GiveWeapon in a netgame: a placed weapon stays, and gives five clips in deathmatch
  // (nothing else to pick up there: a deathmatch start may sit on a box of shells)
  await db.exec(`DELETE FROM things t WHERE ABS(t.x - ${d2.X}) < 64 AND ABS(t.y - ${d2.Y}) < 64
    AND t.thing_type IN (SELECT tt.thing_type FROM thing_types tt WHERE tt.pickup IS NOT NULL)`);
  const sg = await spawn(2001, d2.X, d2.Y);
  await db.exec('UPDATE player SET shells = 0, has_shotgun = 0 WHERE id = 2');
  await db.exec('DELETE FROM sound_events');
  await tic([IDLE, IDLE]);
  const got = await one('SELECT has_shotgun, shells, pending_weapon, msg_tics FROM player WHERE id = 2');
  const still = await one(`SELECT COUNT(*) n FROM things WHERE id = ${sg}`);
  const wsnd = await one("SELECT COUNT(*) n FROM sound_events WHERE sound = 'DSWPNUP' AND listener = 2");   // (player 1 may stand on a weapon too)
  assert(got.HAS_SHOTGUN === 1 && got.SHELLS === 20 && got.PENDING_WEAPON === 3 && still.N === 1 && wsnd.N === 1,
    `player 2 walks over a shotgun: has it, 20 shells (five clips), it stays on the map, the sound for player 2 alone (${JSON.stringify(got)}, ${still.N}, ${wsnd.N})`);
  await db.exec('UPDATE player SET shells = 50 WHERE id = 2');
  await db.exec('DELETE FROM sound_events');
  await tic([IDLE, IDLE]);
  const again = await one("SELECT COUNT(*) n FROM sound_events WHERE sound = 'DSWPNUP' AND listener = 2");
  assert((await one('SELECT shells FROM player WHERE id = 2')).SHELLS === 50 && again.N === 0, 'with it and full shells: nothing, not even the sound');
  await db.exec(`DELETE FROM things WHERE id = ${sg}`);
  // frags: player 2 kills player 1, player 1 kills themself
  const t1 = await thing(1);
  await db.exec(`EXECUTE PROCEDURE damage_player(1000, ${d2.ID}, 1)`);
  const f1 = await all('SELECT killer, victim, n FROM frags WHERE n > 0 ORDER BY killer, victim');
  const h2 = await tic([IDLE, IDLE], 2);
  const h1 = await tic([IDLE, IDLE], 1);
  assert(f1.length === 1 && f1[0].KILLER === 2 && f1[0].VICTIM === 1 && f1[0].N === 1 && h2.FRAGS === 1 && h1.FRAGS === 0 && h1.DEATHMATCH === 1,
    `player 2 kills player 1: frags[2][1] = 1; the status bar says 1 for player 2, 0 for player 1`);
  for (let i = 0; i < 4; i++) await tic([IDLE, IDLE]);
  await tic([[0, 0, 0, 0, 1, 0, 0], IDLE]);
  await tic([IDLE, IDLE]);
  const back = await one('SELECT p.keycards, p.dead, t.x, t.y, t.id FROM player p JOIN things t ON t.id = p.thing_id WHERE p.id = 1');
  const fogs = (await one("SELECT COUNT(*) n FROM things WHERE thing_type = 9016")).N;
  assert(back.DEAD === 0 && back.ID !== t1.ID && onStart(back) && back.KEYCARDS === 7 && fogs >= 1,
    'reborn the tic after use: at a deathmatch start (G_CheckSpot: clear of the corpse and everything solid), teleport fog beside it, every card again');
  await db.exec(`EXECUTE PROCEDURE damage_player(1000, ${back.ID}, 1)`);
  const h1b = await tic([IDLE, IDLE], 1);
  assert((await one('SELECT n FROM frags WHERE killer = 1 AND victim = 1')).N === 1 && h1b.FRAGS === -1, 'player 1 blows themself up: frags[1][1] = 1, and the status bar says -1');
  await db.exec('EXECUTE PROCEDURE damage_player(1000, NULL, 2)');
  const h2b = await tic([IDLE, IDLE], 2);
  // (P_KillMobj: with no source, target->player->frags[target->player]++)
  assert(h2b.FRAGS === 0 && (await one('SELECT n FROM frags WHERE killer = 2 AND victim = 2')).N === 1,
    'the world (slime, a crusher) killing player 2 counts against them, as a suicide: frags[2][2] = 1, the status bar 1 - 1 = 0');
  // -timer: the level ends after a minute
  await db.exec('UPDATE game SET time_limit = 1 WHERE id = 1');
  await db.exec('UPDATE game SET tic = 2098 WHERE id = 1');
  await tic([IDLE, IDLE]);
  const e0 = (await one('SELECT exit_kind FROM game')).EXIT_KIND;
  await tic([IDLE, IDLE]);
  const e1 = (await one('SELECT exit_kind, tic FROM game'));
  assert(e0 === 0 && e1.EXIT_KIND === 1 && e1.TIC === 2100, '-timer 1: the level exits at tic 2100, a minute in');

  // -altdeath: what's picked up comes back 30 seconds later, in a puff of fog
  await loadMap(db, wad, res, map, { skill: 3, players: 2, deathmatch: 2 });
  await db.exec('UPDATE game SET rng = 99 WHERE id = 1');
  const a2 = await thing(2);
  await db.exec('UPDATE player SET health = 50, armor = 0, shells = 0, has_shotgun = 0');
  const medi = await spawn(2012, a2.X, a2.Y);
  const sg2 = await spawn(2001, a2.X + 1, a2.Y);
  const sphere = await spawn(2022, a2.X, a2.Y + 1);
  const clip = await spawn(2007, a2.X + 1, a2.Y + 1);
  await db.exec(`UPDATE things SET flags = BIN_OR(flags, 65536) WHERE id = ${clip}`);   // (MF_DROPPED: as a zombie drops it)
  await db.exec('UPDATE player SET bullets = 0');
  await tic([IDLE, IDLE]);
  const gone = (await one(`SELECT COUNT(*) n FROM things WHERE id IN (${medi}, ${sg2}, ${sphere}, ${clip})`)).N;
  const queue = await all('SELECT id, ttype, tic FROM respawn_queue ORDER BY id');   // (plus whatever lay on that start)
  const p2 = await one('SELECT health, has_shotgun, shells, invuln_tics, bullets FROM player WHERE id = 2');
  const queued = (t) => queue.some((q) => q.TTYPE === t);
  assert(gone === 0 && p2.HEALTH === 75 && p2.HAS_SHOTGUN === 1 && p2.SHELLS >= 8 && p2.INVULN_TICS > 0 && p2.BULLETS === 5
    && queued(2012) && queued(2001) && !queued(2022) && !queued(2007),
    `altdeath: a medikit, shotgun, invulnerability and a dropped clip are all taken (the shotgun like in single player); the first two queue to respawn (${queue.length} things do), the sphere and the dropped clip never`);
  // (both players out of the way: whoever stands on the spot would take it right back, as in DOOM)
  await db.exec("UPDATE things SET x = x + 300, y = y + 300 WHERE kind = 'player'");
  for (let i = 0; i < 30 * 35 - 1; i++) await tic([IDLE, IDLE]);
  const early = (await one('SELECT COUNT(*) n FROM respawn_queue')).N;
  const perTic = [];
  for (let k = 0; k < queue.length; k++) {
    await tic([IDLE, IDLE]);
    perTic.push((await one('SELECT COUNT(*) n FROM respawn_queue')).N);
  }
  const backMedi = await one(`SELECT COUNT(*) n FROM things WHERE thing_type = 2012 AND x = ${a2.X} AND y = ${a2.Y}`);
  const backSg = await one(`SELECT COUNT(*) n FROM things WHERE thing_type = 2001 AND x = ${a2.X + 1} AND y = ${a2.Y}`);
  const fog = await one('SELECT COUNT(*) n FROM things WHERE thing_type = 9017');
  const itmbk = await one("SELECT COUNT(*) n FROM sound_events WHERE sound = 'DSITMBK'");
  assert(early === queue.length && perTic.every((n, k) => n === queue.length - k - 1) && backMedi.N === 1 && backSg.N === 1
    && fog.N === queue.length && itmbk.N === queue.length,
    `P_RespawnSpecials: 30 seconds on they come back where they were, one a tic (${perTic.join(', ')} left), each in fog with its sound`);
  // co-op (no deathmatch): placed weapons stay too, but the keys are there and the players at their own starts
  await loadMap(db, wad, res, map, { skill: 3, players: 2, deathmatch: 0, timer: 0 });
  const c2 = await thing(2);
  const coopKeys = (await one("SELECT COUNT(*) n FROM things t JOIN thing_types tt ON tt.thing_type = t.thing_type WHERE tt.pickup = 'key'")).N;
  const sg3 = await spawn(2001, c2.X, c2.Y);
  await db.exec('UPDATE player SET shells = 0, has_shotgun = 0, keycards = 0');
  await tic([IDLE, IDLE]);
  const coop = await one('SELECT has_shotgun, shells, keycards FROM player WHERE id = 2');
  // (P_GiveWeapon: a weapon already had does nothing at all – no ammo again, however often it's touched)
  await db.exec('UPDATE things SET momx = momx + 1 / 65536e0 WHERE id = (SELECT thing_id FROM player WHERE id = 2)');
  await tic([IDLE, IDLE]);
  const twice = (await one('SELECT shells FROM player WHERE id = 2')).SHELLS;
  assert(coopKeys === keysOnMap && c2.X === starts[1].X && coop.HAS_SHOTGUN === 1 && coop.SHELLS === 8 && twice === 8 && coop.KEYCARDS === 0
    && (await one(`SELECT COUNT(*) n FROM things WHERE id = ${sg3}`)).N === 1,
    `co-op: keys on the map, no cards given, players at their own starts; a placed shotgun stays and gives two clips here (${coop.SHELLS} shells), and nothing the second time (${twice})`);
}

// ── the next level in a netgame (G_DoLoadLevel, P_SpawnPlayer) ──
// the wounded keep their health, body and all (mobj->health = player->health); one dead at the
// level's end is PST_REBORN there (G_PlayerReborn: the pistol, its bullets, full health)
{
  const nm = wad.mapNames()[1];
  await loadMap(db, wad, res, map, { skill: 3, players: 2, deathmatch: 0 });
  await db.exec('UPDATE player SET health = 37, bullets = 120, has_shotgun = 1, shells = 20 WHERE id = 1');
  await db.exec('UPDATE player SET bullets = 120, has_shotgun = 1, shells = 20 WHERE id = 2');
  await db.exec('EXECUTE PROCEDURE damage_player(1000, NULL, 2)');
  await loadMap(db, wad, res, nm, { skill: 3, newGame: false });
  const p = await all('SELECT p.id, p.health, p.dead, p.bullets, p.has_shotgun, p.shells, t.hp FROM player p JOIN things t ON t.id = p.thing_id ORDER BY p.id');
  assert(p[0].HEALTH === 37 && p[0].HP === 37 && p[0].HAS_SHOTGUN === 1 && p[0].BULLETS === 120
    && p[1].DEAD === 0 && p[1].HEALTH === 100 && p[1].HP === 100 && p[1].HAS_SHOTGUN === 0 && p[1].BULLETS === 50 && p[1].SHELLS === 0,
    `${nm} after ${map}: player 1 comes in with their 37 health (the body too) and their shotgun; player 2, dead at the exit, reborn: ${p[1].HEALTH} health, the pistol and ${p[1].BULLETS} bullets`);
}

// ── the launch options: -nomonsters, -respawn, -fast ──
{
  // -nomonsters: P_SpawnMapThing leaves out MF_COUNTKILL things and lost souls
  const placed = (await one("SELECT COUNT(*) n FROM map_things m JOIN thing_types tt ON tt.thing_type = m.ttype WHERE tt.count_kill = 1 OR m.ttype = 3006")).N;
  await loadMap(db, wad, res, map, { skill: 3, players: 2, deathmatch: 0, nomonsters: 1 });
  const left = (await one("SELECT COUNT(*) n FROM things t JOIN thing_types tt ON tt.thing_type = t.thing_type WHERE tt.count_kill = 1 OR t.thing_type = 3006")).N;
  const g = await one('SELECT nomonsters, respawn, fast, total_kills, total_items FROM game');
  assert(placed > 0 && left === 0 && g.NOMONSTERS === 1 && g.RESPAWN === 0 && g.FAST === 0 && g.TOTAL_KILLS === 0 && g.TOTAL_ITEMS > 0,
    `-nomonsters: none of the map's ${placed} monsters spawn, nothing to kill, the items still there (P_SpawnMapThing)`);
  await tic([IDLE, IDLE]);
  assert((await one("SELECT COUNT(*) n FROM things WHERE kind = 'monster'")).N === 0, 'and the game runs without them');

  // -fast: Nightmare's monsters at any skill (G_InitNew's fastparm)
  await loadMap(db, wad, res, map, { skill: 3, players: 2, nomonsters: 0, fast: 1 });
  const m0 = await thing(1);
  await db.exec("UPDATE things SET st = 'dead', state = NULL, state_tic = NULL, solid = 0 WHERE kind = 'monster'");   // (quiet: the rest stay out of it)
  const imp = await spawn(3001, m0.X - 200, m0.Y);
  // (P_SpawnMissile from where player 1 stands, player 1 its shooter – a missile passes its own
  // shooter – and its target: R_PointToAngle2 to itself is 0, east)
  await db.query(`EXECUTE PROCEDURE spawn_missile_fx(${m0.ID}, 9000)`);
  const ball = await one('SELECT SQRT(momx * momx + momy * momy) v FROM things WHERE thing_type = 9000 ORDER BY id DESC ROWS 1');
  await db.exec('DELETE FROM things WHERE thing_type = 9000');
  // (the old rules' 2; mobjinfo's 8 for the types on DOOM's frame tables)
  const reactions = await one(`SELECT MAX(IIF(tt.on_states = 1, NULL, t.reaction)) r, MIN(IIF(tt.on_states = 1, t.reaction, NULL)) s,
    MAX(IIF(tt.on_states = 1, t.reaction, NULL)) s2 FROM things t JOIN thing_types tt ON tt.thing_type = t.thing_type
    WHERE t.kind = 'monster' AND t.spawn_x IS NOT NULL`);
  const spawnReaction = (reactions.R === 2 || reactions.R === null) && (reactions.S === null || (reactions.S === 8 && reactions.S2 === 8)) ? 2 : `${reactions.R}/${reactions.S}`;
  const stepsAt = async (fast) => {
    await db.exec(`UPDATE game SET fast = ${fast} WHERE id = 1`);
    const demon = await spawn(3002, m0.X + 96, m0.Y);
    // (the demon is on DOOM's frame tables: each run state's tics, as SET_STATE gives them;
    // put back where it started each time, so it never gets close enough to bite)
    const steps = [];
    for (let i = 0; i < 6; i++) {
      await db.exec(`UPDATE things SET reaction = 9, hp = 1000, x = ${m0.X + 96}, y = ${m0.Y}, sector_id = sector_at(${m0.X + 96}, ${m0.Y}) WHERE id = ${demon}`);
      const st = await one(`EXECUTE BLOCK RETURNS (n INTEGER) AS DECLARE a SMALLINT; DECLARE t INTEGER; BEGIN
        SELECT tic FROM game WHERE id = 1 INTO t;
        EXECUTE PROCEDURE set_state(${demon}, (SELECT id FROM states WHERE name = 'S_SARG_RUN${1 + i}'), t) RETURNING_VALUES a;
        SELECT state_tic - :t FROM things WHERE id = ${demon} INTO n; SUSPEND; END`);
      steps.push(st.N);
      await tic([IDLE, IDLE]);
    }
    await db.exec(`DELETE FROM things WHERE id = ${demon}`);
    return steps;
  };
  const quick = await stepsAt(1);
  const usual = await stepsAt(0);
  assert(Math.abs(ball.V - 20) < 0.01 && quick.every((s) => s === 1) && usual.every((s) => s === 2) && spawnReaction === 2,
    `-fast at skill 3: imp fireballs at ${ball.V.toFixed(0)}, demons step every tic (${quick.join(' ')}; without it, every 2: ${usual.join(' ')}), but the monsters keep their reaction time (P_SpawnMobj: Nightmare alone drops it)`);

  // -respawn: a corpse rises as on Nightmare (G_InitNew's respawnmonsters)
  await loadMap(db, wad, res, map, { skill: 3, players: 2, fast: 0, respawn: 1 });
  await db.exec("DELETE FROM things WHERE kind = 'monster'");
  await db.exec('DELETE FROM sound_events');
  const r0 = await thing(1);
  const corpse = await spawn(3001, r0.X + 64, r0.Y);
  await db.exec(`UPDATE things SET st = 'dead', state = (SELECT id FROM states WHERE name = 'S_TROO_DIE5'), state_tic = NULL, hp = 0, solid = 0, dead_tic = 0, spawn_x = x, spawn_y = y, spawn_angle = 1.5 WHERE id = ${corpse}`);
  // the next P_RANDOM is 0 from this state (the tic's only draw is P_NightmareRespawn's 4-in-256 roll: the
  // lights, whose thinkers come before the corpse's and draw too, are put out), at a tic that's a multiple of 32
  await db.exec('UPDATE sectors SET lfx = NULL');
  const rise = async (respawn) => {
    await db.exec(`UPDATE game SET tic = 1024, rng = 255, respawn = ${respawn} WHERE id = 1`);
    await tic([IDLE, IDLE]);
    return (await one(`SELECT st, hp, solid, dead_tic FROM things WHERE id = ${corpse}`));
  };
  const stays = await rise(0);
  const up = await rise(1);
  const tele = (await one("SELECT COUNT(*) n FROM sound_events WHERE sound = 'DSTELEPT'")).N;
  assert(stays.ST === 'dead' && up.ST === 'idle' && up.HP === 60 && up.SOLID === 1 && up.DEAD_TIC === null && tele === 1,
    `-respawn at skill 3: the imp's corpse stays down without it, and rises with it when leveltime is 1024 (the port's tic 1025), in teleport fog (P_NightmareRespawn)`);
}

// ── chat (hu_stuff.c): a character a tic in the ticcmd, put together on the other side ──
{
  const said = { 1: [], 2: [], 3: [] };
  const peer = (me, players = 3, strings) => new Chat({ me, players, strings, say: (text, forMe) => said[me].push([text, !!forMe]) });
  const [a, b, c] = [peer(1), peer(2), peer(3)];
  const type = (chat, keys) => keys.map((k) => (Array.isArray(k) ? chat.key(k[0], true) : chat.key(k)));
  // a tic: each peer's next chatchar, the same set to every peer (as the lockstep delivers it)
  const run = (n = 200) => {
    for (let i = 0; i < n; i++) {
      const chars = [a, b, c].map((p) => p.dequeue());
      for (const p of [a, b, c]) p.ticker(chars);
    }
  };
  const ate = type(a, ['t', 'h', 'i', 'Backspace', 'e', 'y', ' ', '1', 'ArrowUp', '{', 'Enter']);
  assert(ate.join() === 'true,true,true,true,true,true,true,true,false,false,true' && !a.on,
    'T opens the line, letters, space, digits, Backspace and Enter are taken; an arrow key and a { go on to the game (HUlib_keyInIText)');
  assert(a.queue.length === 9 && a.queue[0] === HU_BROADCAST, `the line queues for the ticcmds: the destination (everyone) first, then 8 characters (${a.queue.length})`);
  run();
  assert(JSON.stringify(said[1]) === '[["HEY 1",false]]' && JSON.stringify(said[2]) === '[["g:HEY 1",true]]' && JSON.stringify(said[3]) === '[["g:HEY 1",true]]',
    `the sender sees their own line, the others "g:HEY 1" by the sender's colour, for them, with the beep (${JSON.stringify(said)})`);
  // to one player: B is player 3 (brown); player 2 hears nothing
  for (const k of Object.keys(said)) said[k] = [];
  type(a, ['b', 'p', 's', 't', 'Enter']);
  run();
  assert(said[3].length === 1 && said[3][0][0] === 'g:PST' && said[2].length === 0, 'B talks to brown alone: player 3 hears it, player 2 doesn\'t');
  // your own colour's key: talking to yourself, and the game still sees the key
  for (const k of Object.keys(said)) said[k] = [];
  const self = a.key('g');
  assert(self === false && !a.on && said[1].length === 1 && a.queue.length === 0, `G for green, as green: "${said[1][0]?.[0]}", and no chat (HUSTR_TALKTOSELF)`);
  // two players: G/I/B/R aren't chat keys at all
  const two = new Chat({ me: 1, players: 2 });
  assert(two.key('i') === false && !two.on && two.key('t') === true && two.on, 'with two players only T talks (the colour keys need three)');
  // Alt+digit: a macro, after an Enter that sends what was typed so far
  for (const k of Object.keys(said)) said[k] = [];
  type(b, ['t', 'o', 'k', ['3']]);
  run();
  const macro = chatStrings().macros[3];
  assert(!b.on && JSON.stringify(said[2]) === JSON.stringify([[macro, false]])
    && JSON.stringify(said[1].map((m) => m[0])) === JSON.stringify(['i:OK', `i:${macro.toUpperCase()}`]),
    `Alt+3 sends "${macro}" (chat_macros[3]), and first what was typed: ${JSON.stringify(said[1].map((m) => m[0]))}`);
  // Escape closes the line without an Enter: the others keep what came, and it leads the next one (as in DOOM)
  for (const k of Object.keys(said)) said[k] = [];
  type(c, ['t', 'a', 'b', 'Escape']);
  run();
  type(c, ['t', 'c', 'Enter']);
  run();
  assert(said[1].length === 1 && said[1][0][0] === 'b:ABC', `Escape drops the line here, not there: the next one arrives as "${said[1][0]?.[0]}"`);
  // a DEHACKED names the players and the macros
  const deh = chatStrings(new Map([['HUSTR_PLRGREEN', 'Verde: '], ['HUSTR_CHATMACRO0', 'Nein']]));
  const d1 = peer(1, 2, deh);
  const d2 = peer(2, 2, deh);
  for (const k of Object.keys(said)) said[k] = [];
  d1.key('t'); d1.key('0', true);
  for (let i = 0; i < 20; i++) { const ch = [d1.dequeue(), d2.dequeue()]; d1.ticker(ch); d2.ticker(ch); }
  assert(said[2].length === 1 && said[2][0][0] === 'Verde: NEIN' && said[1][0][0] === 'Nein', `a DEHACKED's HUSTR_PLRGREEN and HUSTR_CHATMACRO0: "${said[2][0]?.[0]}"`);
  // the line holds 80 characters, the queue 127
  const long = peer(1);
  long.key('t');
  for (let i = 0; i < 200; i++) long.key('x');
  assert(long.line.text.length === 80 && long.queue.length === 127 && said[1].at(-1)[0] === chatStrings().unsent,
    `a long line stops at 80 characters (HU_MAXLINELENGTH); the queue at 127, then "${chatStrings().unsent}" (HUSTR_MSGU)`);
}

// and alone it's still player 1 and DOOM_TIC
await loadMap(db, wad, res, map, { skill: 3, players: 1 });
const n = (await one('SELECT COUNT(*) n FROM player')).N;
const pl = (await one("SELECT COUNT(*) n FROM things WHERE kind = 'player'")).N;
assert(n === 1 && pl === 1, 'back to one player: one row, one player thing');

await db.close();
console.log(failures ? `${failures} failure(s)` : 'netgame ok');
process.exit(failures ? 1 : 0);
