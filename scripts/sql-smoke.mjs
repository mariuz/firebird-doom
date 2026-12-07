// sql-smoke.mjs – run the game's SQL against the real Firebird WASM engine
// in Node: load a WAD, play some tics, render frames, and assert on data.
//
//   WAD=path/to/freedoom1.wad node scripts/sql-smoke.mjs [MAP]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FirebirdBrowser, DirectTransport } from 'firebird-wasm/browser';
import { Wad } from '../src/wad.js';
import { createSchema, loadResources, loadMap } from '../src/loader.js';
import { expandWalls, visplaneMarks } from '../src/renderer.js';
import { inlineFixedPoint } from '../src/sql-inline.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wadPath = process.env.WAD ?? path.join(root, 'public/wads/freedoom1.wad');
const mapName = process.argv[2] ?? 'E1M1';
const sql = Object.fromEntries(
  ['schema', 'game', 'render'].map((n) => [n, fs.readFileSync(path.join(root, `sql/${n}.sql`), 'utf8')]),
);

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok   ${msg}`);
}

const t = () => performance.now();
const db = new FirebirdBrowser('memory://doom', { transport: new DirectTransport({ threads: false }) });

let t0 = t();
await createSchema(db, sql);
console.log(`schema        ${(t() - t0).toFixed(0)} ms`);

const wad = new Wad(fs.readFileSync(wadPath));
t0 = t();
const res = await loadResources(db, wad);
console.log(`resources     ${(t() - t0).toFixed(0)} ms (${res.texDefs.length} textures, ${res.flats.length} flats)`);

t0 = t();
await loadMap(db, wad, res, mapName);
console.log(`map ${mapName}     ${(t() - t0).toFixed(0)} ms`);

const counts = (await db.query(
  `SELECT (SELECT COUNT(*) FROM linedefs) l, (SELECT COUNT(*) FROM sectors) s,
          (SELECT COUNT(*) FROM things) t, (SELECT COUNT(*) FROM things WHERE kind = 'monster') m,
          (SELECT COUNT(*) FROM things WHERE sector_id IS NULL) nosec
     FROM rdb$database`,
)).rows[0];
console.log(counts);
assert(counts.L > 0 && counts.S > 0, 'map geometry loaded');
assert(counts.NOSEC === 0, 'every thing located in a sector by the BSP walk');

const tic = (args) =>
  db.query('SELECT * FROM doom_tic(?, ?, ?, ?, ?, ?, ?, ?)', args).then((r) => r.rows[0]);

let s = await tic([1, 0, 0, 0, 0, 0, 0, 0]);
const start = { x: s.PX, y: s.PY };
console.log('start', start, 'health', s.HEALTH);

t0 = t();
for (let i = 0; i < 10; i++) s = await tic([2, 1, 0, 0, 0, 0, 0, 0]);
console.log(`20 tics walking ${(t() - t0).toFixed(0)} ms`);
const moved = Math.hypot(s.PX - start.x, s.PY - start.y);
assert(moved > 20, `player walked forward (${moved.toFixed(1)} units)`);

t0 = t();
s = await tic([6, 0, 0, 0, 1, 1, 0, 0]);   // (S_PISTOL1's 4 tics, then A_FirePistol)
console.log(`fire+use       ${(t() - t0).toFixed(0)} ms; bullets ${s.BULLETS}`);
assert(s.BULLETS < 50, 'pistol consumed a bullet');
const fired = (await db.query("SELECT COUNT(*) n FROM sound_events WHERE sound = 'DSPISTOL'")).rows[0].N;
assert(fired > 0, 'firing queued a DSPISTOL sound event');

for (let i = 0; i < 3; i++) {
  t0 = t();
  const walls = await db.query('SELECT * FROM frame_walls ORDER BY col, depth', [], { rowMode: 'array' });
  const t1 = t();
  const sprites = await db.query('SELECT * FROM frame_sprites ORDER BY depth DESC', [], { rowMode: 'array' });
  const t2 = t();
  console.log(`frame ${i}: walls ${walls.rows.length} rows ${(t1 - t0).toFixed(0)} ms, sprites ${sprites.rows.length} rows ${(t2 - t1).toFixed(0)} ms`);
  if (i === 0) {
    const cols = new Set(walls.rows.map((r) => r[0]));
    assert(cols.size === 320, `every screen column has a wall slice (${cols.size}/320)`);
  }
  await tic([1, 0, 0, 0.3, 0, 0, 0, 0]);
}

// a spectre right in front: its sprite comes out flagged for fuzz, a demon's doesn't
{
  const p = (await db.query("SELECT x, y, angle FROM things WHERE kind = 'player'")).rows[0];
  const at = (d, side) => [p.X + Math.cos(p.ANGLE) * d - Math.sin(p.ANGLE) * side, p.Y + Math.sin(p.ANGLE) * d + Math.cos(p.ANGLE) * side];
  const [sx, sy] = at(60, 10);
  const [dx, dy] = at(60, -10);
  const ids = (await db.query(`EXECUTE BLOCK RETURNS (spectre INTEGER, demon INTEGER) AS BEGIN
      EXECUTE PROCEDURE spawn_thing(58, ${sx}, ${sy}, NULL, 0) RETURNING_VALUES spectre;
      EXECUTE PROCEDURE spawn_thing(3002, ${dx}, ${dy}, NULL, 0) RETURNING_VALUES demon;
      SUSPEND;
    END`)).rows[0];
  const fz = Object.fromEntries((await db.query(`SELECT id, fuzz FROM frame_sprites WHERE id IN (${ids.SPECTRE}, ${ids.DEMON})`)).rows.map((r) => [r.ID, r.FUZZ]));
  assert(fz[ids.SPECTRE] === 1 && fz[ids.DEMON] === 0, `a spectre is drawn as fuzz, a demon isn't (${JSON.stringify(fz)})`);
  await db.exec(`DELETE FROM things WHERE id IN (${ids.SPECTRE}, ${ids.DEMON})`);
}

const a = await db.query('SELECT COUNT(*) n, SUM(col * 1000 + line_id) h FROM frame_walls');
const b = await db.query('SELECT COUNT(*) n, SUM(col * 1000 + line_id) h FROM frame_walls_windowed');
assert(a.rows[0].N === b.rows[0].N && a.rows[0].H === b.rows[0].H,
  `BSP+solidsegs (procedural clip) and brute force (window-function clip) agree (${a.rows[0].N} slices)`);

const vp = (await db.query(
  'SELECT COUNT(DISTINCT col) c, SUM(c_bot - c_top) + SUM(f_bot - f_top) px FROM render_walls WHERE c_bot > c_top OR f_bot > f_top')).rows[0];

// FRAME_WALLS sends five values a slice; the browser works out the opening, the
// clip window (expandWalls) and the visplane rows (visplaneMarks) as RENDER_SLICES
// and RENDER_WALLS do: every one of them must come out the same
const marksAgree = async () => {
  const arr = { rowMode: 'array' };
  const [v] = (await db.query('SELECT vc.h, vc.projy, p.view_z FROM viewcfg vc JOIN player p ON p.id = vc.player_id WHERE vc.id = 1')).rows;
  const map = {
    lines: new Map((await db.query('SELECT id, front_side, back_side FROM linedefs', [], arr)).rows.map((r) => [r[0], { fs: r[1], bs: r[2] }])),
    sides: new Map((await db.query('SELECT id, sector_id FROM sidedefs', [], arr)).rows.map((r) => [r[0], { sector: r[1] }])),
    sectors: new Map((await db.query('SELECT id, floor_h, ceil_h, sky FROM sectors', [], arr)).rows.map((r) => [r[0], { floor: r[1], ceil: r[2], sky: r[3] === 1 }])),
  };
  const full = (await db.query('SELECT col, depth, u, line_id, back_view, open_top, open_bot, clip_top, clip_bot, fsec, c_top, c_bot, f_top, f_bot FROM render_walls', [], arr)).rows;
  const sent = (await db.query('SELECT * FROM frame_walls', [], arr)).rows;
  const whole = expandWalls(sent, map, v.VIEW_Z, v.H, v.PROJY);
  let bad = sent.length === full.length ? 0 : 1;
  for (let i = 0; i < full.length && !bad; i++) {
    const r = full[i];
    const w = whole[i];
    const yTop = Math.max(0, Math.ceil(w[7]));
    const yBot = Math.min(v.H, Math.ceil(w[8]));
    const fs = map.sectors.get(r[9]);
    const scale = v.PROJY / w[1];
    const marks = yTop < yBot ? visplaneMarks(yTop, yBot, v.H / 2 - (fs.ceil - v.VIEW_Z) * scale, v.H / 2 - (fs.floor - v.VIEW_Z) * scale) : r.slice(10);
    if (w.join() !== r.slice(0, 9).join() || marks.join() !== r.slice(10).join()) bad++;
  }
  return { bad, n: full.length, cols: sent[0]?.length };
};
const ma = await marksAgree();
assert(ma.bad === 0 && ma.cols === 5, `FRAME_WALLS sends ${ma.cols} values a slice; the openings, clip windows and visplane rows the browser works out match RENDER_WALLS' on all ${ma.n} slices`);
const planes = (await db.query('SELECT COUNT(*) n FROM frame_visplanes')).rows[0].N;
assert(vp.C === 320 && planes > 0, `visplane spans in every column (${planes} visplanes, ${vp.PX} pixels)`);

// turn around a full circle: every view must close every column
for (let a = 0; a < 8; a++) {
  await tic([1, 0, 0, Math.PI / 4, 0, 0, 0, 0]);
  const r = await db.query(
    'SELECT COUNT(DISTINCT col) c FROM render_walls WHERE MAXVALUE(clip_top, open_top) >= MINVALUE(clip_bot, open_bot)',
  );
  const mk = await marksAgree();
  assert(r.rows[0].C === 320 && mk.bad === 0, `heading ${a * 45}°: all columns closed by a wall, and the browser's slices match (${mk.n})`);
}

// every monster projectile hurts (a NULL damage once aborted the whole tic)
const nodmg = (await db.query("SELECT LIST(thing_type) l FROM thing_types WHERE kind = 'missile' AND dmg_lo IS NULL")).rows[0].L;
assert(!nodmg, `every projectile type has damage (${nodmg ?? 'none missing'})`);
for (const mtype of (await db.query("SELECT thing_type FROM thing_types WHERE kind = 'missile' AND thing_type < 9003 ORDER BY 1")).rows.map((r) => r.THING_TYPE)) {
  await db.exec('UPDATE player SET health = 1000, armor = 0');
  const pl = (await db.query("SELECT x, y, z FROM things WHERE kind = 'player'")).rows[0];
  await db.query(`EXECUTE BLOCK AS DECLARE id INTEGER; BEGIN
      EXECUTE PROCEDURE spawn_thing(${mtype}, ${pl.X + 30}, ${pl.Y}, ${pl.Z + 32}, ${Math.PI}) RETURNING_VALUES id;
      UPDATE things SET momx = -10, momy = 0, owner_id = -1 WHERE id = :id;
    END`);
  for (let i = 0; i < 4; i++) await tic([1, 0, 0, 0, 0, 0, 0, 0]);
  const hp = (await db.query('SELECT health FROM player')).rows[0].HEALTH;
  assert(hp < 1000, `projectile ${mtype} hurts the player (${1000 - hp})`);
}
await db.exec('UPDATE player SET health = 100');

// open a door: stand in front of a DR door (special 1), face it, press USE
const door = (await db.query(
  `SELECT FIRST 1 l.x1, l.y1, l.dx, l.dy, l.len, l.back_sector, s.ceil_h
     FROM linedefs l JOIN sectors s ON s.id = l.back_sector
    WHERE l.special = 1 AND l.len > 32`)).rows[0];
if (door) {
  const nx = door.DY / door.LEN;  // the front side is to the right of v1→v2
  const ny = -door.DX / door.LEN;
  const px = door.X1 + door.DX / 2 + nx * 24;
  const py = door.Y1 + door.DY / 2 + ny * 24;
  await db.exec(`UPDATE things t SET x = ${px}, y = ${py}, momx = 0, momy = 0, angle = ${Math.atan2(-ny, -nx)},
                 sector_id = sector_at(${px}, ${py}) WHERE t.kind = 'player'`);
  await db.exec(`UPDATE things t SET z = (SELECT floor_h FROM sectors s WHERE s.id = t.sector_id) WHERE t.kind = 'player'`);
  await tic([1, 0, 0, 0, 0, 1, 0, 0]);
  await tic([30, 0, 0, 0, 0, 0, 0, 0]);
  const c = (await db.query('SELECT ceil_h FROM sectors WHERE id = ?', [door.BACK_SECTOR])).rows[0].CEIL_H;
  assert(c > door.CEIL_H + 32, `USE opened a door (ceiling ${door.CEIL_H} → ${c})`);
  const snd = (await db.query("SELECT COUNT(*) n FROM sound_events WHERE sound IN ('DSDOROPN', 'DSBDOPN') AND x IS NOT NULL")).rows[0].N;
  assert(snd > 0, 'the door queued a positional opening sound');
}

// the fixed-point helpers written out where game.sql calls them (sql-inline.js): each expansion
// gives what the function gives, on values round the 32-bit wrap, negative, fractional, NULL –
// a query sent here isn't expanded, so the functions themselves are the reference
{
  const vals = [0, 1, -1, 65536, -65536, 2147483647, -2147483648, 2147483648, 4294967295, 123456789, -987654321, 3000000000, -3000000000];
  const dbl = [0, 0.5, -0.5, 1.4999999, -1.5, 1234.567, -0.00001, 32767.99998, null];
  const cases = [];
  for (const a of vals) cases.push(['fx32', [a]]);
  for (const a of vals.slice(0, 9)) for (const b of vals.slice(0, 9)) cases.push(['fx_mul', [a, b]]);
  for (const d of dbl) cases.push(['fx_of', [d]]);
  cases.push(['fx32', [null]], ['fx_mul', [5, null]]);
  const lit = (v) => (v === null ? 'NULL' : String(v));
  let differ = [];
  for (const [fn, args] of cases) {
    const call = `${fn}(${args.map(lit).join(', ')})`;
    const r = (await db.query(`SELECT ${call} f, ${inlineFixedPoint(call)} e FROM rdb$database`)).rows[0];
    if (String(r.F) !== String(r.E)) differ.push(`${call}: ${r.F} vs ${r.E}`);
  }
  const text = "x = fx32(a); -- fx32(b)\n/* fx_mul(c, d) */ s = 'fx_of(e)';\nCREATE OR ALTER FUNCTION fx32 (a BIGINT)";
  const t = inlineFixedPoint(text);
  const untouched = t.includes('-- fx32(b)') && t.includes('/* fx_mul(c, d) */') && t.includes("'fx_of(e)'") && t.includes('FUNCTION fx32 (a BIGINT)') && !t.startsWith('x = fx32(');
  assert(!differ.length && untouched,
    `the fixed-point helpers written out (sql-inline.js) give what the functions give on all ${cases.length} cases, and comments, strings and definitions are left as they are${differ.length ? `: ${differ.slice(0, 3).join('; ')}` : ''}`);
}

await db.close();
console.log('all good');
process.exit(0);
