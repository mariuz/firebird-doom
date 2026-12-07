# Firebird DOOM: how it's built

This is the developer's guide: how a DOOM WAD becomes rows in Firebird, how a game tic and a frame
work, and where every piece lives. The [README](../README.md) is the tour for players and the
curious; [ROADMAP.md](ROADMAP.md) lists what's missing.

## The one rule

**Firebird decides; JavaScript draws.** The whole simulation (movement, monsters, weapons, doors,
lifts, sound propagation, damage) and the visibility half of the renderer (which wall slice is in
which column, at what depth, through which clip window, and which sprite frame faces the camera) are
SQL and PSQL running in Firebird 6.0, compiled to WebAssembly and running in a Web Worker in the
page. JavaScript turns the rows Firebird returns into pixels (texture lookups, colormap lighting,
the palette) and handles input, sound, music and the screens that aren't the 3D view (status bar,
automap, intermission, endings).

When adding a feature, put game logic in SQL. Only presentation goes in JS.

## Files

| Path | What it is |
| --- | --- |
| `sql/schema.sql` | Every table: the WAD as rows (`vertexes`, `linedefs`, `sidedefs`, `sectors`, `segs`, `ssectors`, `nodes`, `map_things`), the resource catalogue (`textures`, `flats`, `sprite_frames`, `thing_types`), live state (`game`, `player`, `things`, `movers`), and derived acceleration structures (`line_blocks`, `sound_links`, `sound_flood`, `screen_cols`, `viewcfg`). |
| `sql/game.sql` | The simulation, as PSQL procedures. `DOOM_TIC` is the entry point (see below). The frame tables' machine is here too: `SET_STATE` (`P_SetMobjState`), `STATE_ACTION` (the actions by name, each its own procedure: `A_LOOK`, `A_CHASE`, `A_FACE_TARGET`, `A_BULLETS`, …) and `STATES_THINK`, which `WORLD_TIC` runs every tic. Every type but the markers (`thing_types.on_states`, `thinginfo.js`'s `ON_STATES`) spawns into it; each state's `mode` is kept in `things.st` by `SET_STATE`, for the queries that ask whether a thing can be shot or is a corpse. (The old per-mode rules, `MONSTERS_THINK`, are gone: ROADMAP, phase 6.) The weapon in the player's hands runs on the same table (phase 4): `SET_PSPRITE` (`P_SetPsprite`), `MOVE_PSPRITES` (`P_MovePsprites`, from `PLAYER_THINK`) and `PSPRITE_ACTION` (`A_WeaponReady`, `A_ReFire`, `A_Lower`, `A_Raise`, `A_GunFlash`, each weapon's fire action), over the player's two psprites in `player` and `weapon_info` (`weaponinfo[]`). |
| `sql/render.sql` | The visibility half of the renderer: `RENDER_SLICES` (brute force), `RENDER_SLICES_BSP` (BSP walk with solidsegs), `RENDER_WALLS` (clipping and visplane rows), `RENDER_SPRITES`, and the views `FRAME_WALLS`, `FRAME_WALLS_WINDOWED`, `FRAME_SPRITES`, `FRAME_SECTORS`, `FRAME_VISPLANES`. |
| `src/main.js` | The page: boots Firebird, loads WADs and maps, reads input, runs the frame loop, and owns the intermission and finale objects, the settings and the cheats. |
| `src/sql-inline.js` | `inlineFixedPoint`: as `createSchema` loads `game.sql`, every call of the fixed-point helpers `fx32`, `fx_mul` and `fx_of` is written out as the expression it stands for, its arguments cast to the parameters' types: a PSQL function call costs several µs, the arithmetic a fraction of that. The functions stay defined. |
| `src/loader.js` | WAD → Firebird: `createSchema`, `loadResources` (textures, flats, sprites, thing types), `loadMap` (one level's lumps plus `INIT_MAP`), `setView`, `setRenderer`. Bulk inserts go through `execBatch`, with every value bound as a parameter. |
| `src/wad.js` | The WAD reader: lumps, maps, pictures (column-major `pix` plus `alpha`), texture composition, `COLORMAP`. `new Wad(iwad, ...pwads)` merges files like `W_AddFile` (each lump knows its `file`); `dehacked()` is every file's patch in order. |
| `src/thinginfo.js` | DOOM's `mobjinfo`, trimmed: every thing type's sprite, size, health, speed, frames, attacks, sounds, flags (`hang`, `floats`, `shadow`, `mass`). Loaded into `THING_TYPES`. |
| `src/states.js` | DOOM's state table, info.c's `states[]`, mobjinfo's state columns and d_items.c's `weaponinfo[]`, and m_random.c's `rndtable` and tables.c's `finesine` and `tantoangle`, as data: the one GPL-2 file (made by `scripts/gen-states.mjs`, never edited by hand). Loaded into the `states` table and `thing_types`' eight state columns; played from for the types in `ON_STATES` (phase 2 of the frame tables, ROADMAP). `thinginfo.js`'s `MOBJ_TYPE` ties the types a map doesn't place to theirs. |
| `src/renderer.js` | The rasteriser: walls, visplanes (`R_MakeSpans`/`R_MapPlane`), sky, masked middles and sprites, fuzz, HUD patches, automap lines. **Works in palette indices.** |
| `src/present.js` | The last step: palette indices → colours. `WebGLPresenter` (a fragment shader over a 256×14 palette texture) or `Canvas2DPresenter`. Smooth upscaling. |
| `src/hud.js` | The status bar, the weapon sprite (with fuzz and fixed colormaps), messages. |
| `src/automap.js` | The automap's colour rules (`AM_drawWalls`), as palette indices, and `AutomapView`: its window (scale, centre, follow, grid, marks; `AM_Responder`/`AM_Ticker`). |
| `src/intermission.js` | `wi_stuff.c`: stats, time and par, "Entering", the episode maps and their animations. |
| `src/finale.js` | `f_finale.c`: Doom I endings with their art and the bunny scroll, Doom II text screens, the cast call. DEHACKED string parsing and the Freedoom text fallback. |
| `src/progress.js` | `G_DoCompleted`'s next-map rules, secret exits included. |
| `src/savegame.js` | Save and load: `captureGame` (the live tables as JSON), `restoreGame` (written back over a freshly loaded map, `thing_seq` moved on), `saveStore` (IndexedDB, or memory). |
| `src/demo.js` | Demos: `DemoRecorder` (start + every `DOOM_TIC` call), `DemoPlayer`, `demoProblem`. Recording, playback and the buttons are wired in `main.js`. |
| `src/lmp.js` | DOOM's demo files: `parseLmp`, `writeLmp`, `portCmd` (a vanilla ticcmd as the port's DOOM_TIC arguments). `scripts/lmp-sync.mjs` plays one against the oracle's trace; `scripts/oracle/` builds the oracle (Chocolate Doom, headless, with `dump.c` wrapping G_Ticker). |
| `src/menu.js` | The title loop (`D_DoAdvanceDemo`) and the menus (`m_menu.c`): `Menu` (menus, cursor, messages, sliders; actions are callbacks) and `TitleLoop`. |
| `src/dehacked.js` | DeHackEd: `parseDehacked`, `applyDehacked` (a patched copy of `THING_TYPES`, of DOOM's frame tables (`STATES`, `WEAPONINFO`, `MOBJINFO`'s states: Frame, Pointer, Weapon and Thing blocks), the `RULES` row, cheat spellings, par times, a report of what can't apply), `MOBJ_TYPES`, `SFX`. Applied in `loadResources`. |
| `src/cheats.js` | `cht_CheckCheat`: readers for fixed cheats, IDCLEV/IDMUS digits, `clevMap`, `idmusMap`. |
| `src/audio.js` / `src/channels.js` | Sound effects from `SOUND_EVENTS` on DOOM's 8 channels (`S_StartSound`, `S_getChannel`, `S_AdjustSoundParams`, `S_UpdateSounds`). |
| `src/music.js` / `src/dmx.js` / `src/opl.js` / `src/opl-worklet.js` | Music: MUS/MIDI read into events, DOOM's DMX driver turning them into register writes with the WAD's `GENMIDI`, an emulated YM3812 (OPL2), all in an AudioWorklet. |
| `public/` | `index.html`, `style.css`, `sw.js` (offline play: the build stamps in its version and file list), `demos/`, and `wads/` (fetched, not committed). |
| `scripts/` | The build (`build.mjs`, esbuild-wasm), `fetch-wad.mjs`, the tests (`test-all.mjs` runs them all), `screenshot.mjs`, `bench.mjs`, `relay-dev.mjs` (the relay under Node). |
| `worker/` | The netgame relay, a Cloudflare Worker (`relay.js`, `wrangler.toml`): room codes in a Durable Object, TURN credentials from Cloudflare's API. The page uses it through `relayClient` in `src/net.js`; deploying is in its README. |

## Boot

1. `main.js` starts Firebird (`firebird-wasm`'s `FirebirdBrowser` with a Worker built from its
   `worker-entry.js`) on an in-memory database and runs `createSchema`, which executes the three SQL
   files.
2. `loadGame` fetches the chosen Freedoom IWAD (or the WAD picker supplies one). `useWad` copies its
   resources into Firebird with `loadResources` and creates a `Renderer` for it. The `Renderer`
   gets attached to the page's presenter.
3. `startMap` runs `loadMap`, which inserts the level's lumps and calls `INIT_MAP`. That derives
   denormalised line coordinates, the blockmap, the sound-link graph and the BSP child bounding
   boxes, spawns the things for the chosen skill (stored in `game.skill`), and resets the player (or only the per-level state, when
   not a new game).
4. The frame loop starts (`requestAnimationFrame`, with a timer as backstop), on the title loop:
   the first map is loaded underneath but doesn't tick until a game starts from the menu.

## A tic

`SELECT * FROM doom_tic(tics, fwd, side, turn, fire, use, weapon, run)` advances the game `tics`
tics (1–6, catching up to 35 Hz) and returns one row: everything the HUD needs, plus `exit_kind`.
Per tic, `DOOM_TIC` runs:

- `PLAYER_THINK`, for each player: `P_PlayerThink` in its order. The turn and thrust
  (`P_MovePlayer`) and the view (`P_CalcHeight`), sector specials, use lines, weapons (the shots:
  `BULLET_SLOPE` and `AIM_LINE_ATTACK`, `LINE_ATTACK` over `PATH_INTERCEPTS`, P_PathTraverse in
  16.16; `FIRE_MISSILE`), noise (`NOISE_ALERT`). A hit is `DAMAGE_THING` / `DAMAGE_PLAYER`
  (P_DamageMobj), whose thrust (`DAMAGE_THRUST`) sets the momentum `XY_MOVEMENT_MOBJ` moves a
  monster, corpse or barrel by. The fixed-point sums its body moves
  by are PSQL functions next to `P_RANDOM` (`FX_MUL`, `FX_DIV`, `POINT_ON_LINE_SIDE`,
  `POINT_TO_ANGLE2`, …) over the `FINESINE` and `TANTOANGLE` tables; positions stay DOUBLE
  columns, each a whole number of 1/65536ths, so they go to 16.16 and back exactly.
- `WORLD_TIC`: `P_RunThinkers`. The lights' countdowns all at once (`LIGHTS_COUNT`: no draws in
  them), then `THINK_ALL`: every thinker with something to do this tic, in the list's order
  (`RUN_THINKERS`). The order is each thinker's key: a thing's is twice its id (`THINGS.THINK_KEY`
  for a player's body at the level's start, among the map's things where its start is), a
  light's (`SECTORS.LFX_KEY`) and a mover's (`MOVERS.THINK_KEY`) come from `THING_SEQ` as it's
  made, so `P_SpawnSpecials`' follow the map's things and whatever is made later follows them.
  Each is dispatched to its step:
  - a thing (`THING_THINK`, `P_MobjThinker`): its movement – a player's body (`PLAYER_BODY`:
    `XY_MOVEMENT_FX` with `TRY_MOVE_FX` through `CHECK_POSITION_FX` over the map's own
    `BLOCKMAP` rows, walk-over lines from its spechit list, `SLIDE_MOVE_FX`'s traced slide;
    `Z_MOVEMENT_FX`; its pickups, `TOUCH_SPECIALS`, at each spot `CHECK_POSITION_FX` is asked
    about), a missile's (`MISSILE_STEP`: `TRY_MOVE_MISSILE`), a charging lost soul's or anything
    else thrown (`XY_MOVEMENT_MOBJ`: `TRY_MOVE_MOBJ`, `SKULL_CONTACT`) – its fall or float (`Z_STEP`), then its
    state's countdown (`SET_STATE`, which calls the next state's action: A_Look, A_Chase, the
    attacks, …), and on Nightmare a corpse's chance to rise (`NIGHTMARE_STEP`). A monster sees
    by `SIGHT_FX` (P_CheckSight through the BSP, in 16.16) and looks by `LOOK_FOR_PLAYERS`; it
    walks by `P_MOVE_FX` / `NEW_CHASE_DIR_FX` through `TRY_MOVE_MOBJ` (P_TryMove on
    `CHECK_POSITION_FX`, the player's own);
  - a light at the end of its count (`LIGHT_STEP`: T_LightFlash, T_StrobeFlash, T_FireFlicker);
  - a door, lift, floor or crusher (`MOVER_STEP`: T_VerticalDoor, T_PlatRaise, T_MoveFloor,
    T_MoveCeiling by `MOVERS.MTYPE`, DOOM's own types). Each step is `MOVE_PLANE` (T_MovePlane),
    then `CHANGE_SECTOR` (P_ChangeSector): everything in the sector's block box looks again at its
    floor and ceiling (`THING_HEIGHT_CLIP`), and what no longer fits is crunched, removed, hurt
    or sends the plane back. Every thing keeps its `FLOORZ` and `CEILZ` (P_SpawnMobj's, then
    P_TryMove's and P_ChangeSector's); `THINGS.LINK_SEQ` is DOOM's blocklinks' order (a trigger
    bumps it when x or y change), and every walk over a block's things goes newest-linked first.

  After the thinkers, `BUTTONS_TICK` (P_UpdateSpecials): a repeatable switch's button
  (`BUTTONS`, from `CHANGE_SWITCH_TEXTURE`'s P_StartButton) counts down and puts the texture back.

  What a thinker makes on its turn (a missile, blood, a door) runs this same tic, after the
  rest, as DOOM's new thinkers do at the end of its list. `THINK_KEY`, a context variable,
  says whose turn it is (-1 during `PLAYER_THINK`): a state set on a thing whose turn is still
  to come this tic, or a thing spawned, counts down this tic too (`THINK_AHEAD`), so it ends a
  tic sooner. A thing set moving by a thinker before its turn (a monster pushed by a shot) goes
  in `LATE_MOVERS`, a temporary table, and `RUN_LATE` runs it in its turn, before the next
  thinker in the list: DOOM runs every mobj every tic, the list here only those with something
  to do. `MOVERS_THINK`, `LIGHTS_THINK`, `MISSILES_THINK`,
  `NIGHTMARE_RESPAWN` and `STATES_THINK` (the things alone) are the same steps in a loop, for
  the tests.
- The countdowns: damage and bonus flashes, messages, power-ups.

**Determinism.** Every chance goes through `P_RAND256()` (or `P_RANDOM()`, the same draw over 256,
or `P_RAND_AND(mask)`): DOOM's `P_Random`, the next of `RNDTABLE`'s 256 numbers after the index
`GAME.RNG`. Never `BIN_AND(p_rand256(), …)`: Firebird evaluates the argument twice, two draws. `loadMap` restarts `thing_seq` at 1. So the same map, skill, seed and `DOOM_TIC`
calls always give the same game, which is what demos rely on. Never call `RAND()` in the game
SQL, and never let a tic depend on wall-clock time or on the frame rate except through `tics`.
And never let it depend on physical row order: cursors whose order matters say `ORDER BY`
(`STATES_THINK` runs in id order, like `P_RunThinkers` in spawn order), and `p_random()` is
never drawn inside a multi-row `UPDATE` (`LIGHTS_THINK` flickers one sector at a time).

Sounds are rows: `PLAY_SOUND` inserts into `SOUND_EVENTS`, and the page plays whatever is newer
than the last id it saw. Exits set `game.exit_kind` (1 normal, 2 secret, 3 restart after death).
The page sees it in the `DOOM_TIC` row and takes over with the intermission.

## A frame

After the tic, the page queries `FRAME_SECTORS`, then `FRAME_WALLS`, `FRAME_SPRITES` and the new
`SOUND_EVENTS` together, so the Worker never idles between them.

- `FRAME_WALLS` reads `RENDER_WALLS`. That reads slices from `RENDER_SLICES_BSP` (or
  `RENDER_SLICES`, chosen by `viewcfg.use_bsp`), walks each column front to back carrying the
  open window, and emits one row per visible slice. `RENDER_WALLS` gives fourteen values a
  slice. `FRAME_WALLS` passes on five (column, depth, texture u, line, side), because the
  hand-off costs per value; `expandWalls` and `visplaneMarks` in `renderer.js` work out the
  opening, the clip window and the visplane rows again from those and `FRAME_SECTORS`.
- The page asks `FRAME_SECTORS` first. When the view (position, angle, height, size, renderer)
  and every sector's floor, ceiling and sky are as they were for the last `FRAME_WALLS`, it
  draws that answer again instead of asking.
- `FRAME_SPRITES` projects things in front of the camera and picks the rotation frame. It adds
  the light level, and the `fuzz` flag for `MF_SHADOW`.
- `renderer.drawView` draws walls column by column, groups the visplane rows into visplanes
  (`R_FindPlane`/`R_CheckPlane`), draws them as spans, then masked middles and sprites far to near,
  clipped by the walls in front.
- `composeView` scales the view into the 320×200 screen, the HUD goes on top, then
  `renderer.present(palette)` hands the screen to the presenter.

### Palette indices, all the way

The view (`fb`) and the screen (`sfb`) are `Uint8Array`s of **palette indices already lit through
`COLORMAP`**, as in DOOM. `cmap[level * 256 + index]` does all lighting. Level 0–31 is the light
level, 32 is the invulnerability greys and 6 is the fuzz darkening. The 14 `PLAYPAL` palettes (pain
red 1–8, pickup gold 9–12, radiation green 13) are applied only in `present`. Screenshots and
tests read colours through `renderer.toRGBA(palette)`.

The presenters are in `present.js`. WebGL uploads the screen as a 320×200 `LUMINANCE` texture,
and the fragment shader looks each index up in a 256×14 RGBA texture. Smooth upscaling is a
manual bilinear filter over four **colour** lookups, never over indices. Canvas 2D runs a palette
loop and `putImageData`, and smooths with CSS. A canvas keeps the first kind of context it gave
out, so switching presenter replaces the canvas element (`applyDisplay` in `main.js`, which
rebinds the input listeners).

## Screens outside the 3D view

The title loop and the menu come first in `frame()`. While either is up, nothing else ticks: the
menu draws over a snapshot of the screen taken when it opened, so the game waits behind it.

When an exit is seen, the page stops calling `DOOM_TIC` and runs one of these objects on its own
35 Hz clock, until it reports `done`:

1. `Intermission` (all exits except Doom I's E?M8): stats, then "Entering". It knows `fromName`
   and `secret`.
2. `Finale`, when `Finale.available(wad, map, secret)` says the exit has a screen: Doom II's text
   screens, the cast call, Doom I's endings.
3. `startMap(nextMap(...))`, keeping the inventory.

Each screen is split into a pure **state machine** (`IntermissionState`, `FinaleState`,
`BackAnims`, `bunnyFrame`) and a **drawing class** that paints palette indices into
`renderer.sfb`. Tests drive the state machines headless, and draw with a stub renderer that
records `patch` calls, or with the real renderer reading `toRGBA`.

### Story text and DEHACKED

Freedoom ships its story text, cast names and more in a `DEHACKED` lump in BEX format.
`parseDehStrings` handles the `[STRINGS]` section, with `\n` escapes and backslash continuation
lines. id's own IWADs keep the text in the executable, so:

- **Doom I endings** without text go straight to their art (`CREDIT`/`HELP2`, `VICTORY2`, the
  bunny, `ENDPIC`).
- **Doom II screens** borrow Freedoom Phase 2's `C1TEXT`–`C6TEXT`. `scripts/build.mjs` extracts
  them from the bundled `freedoom2.wad` into `dist/wads/freedoom-strings.json` (BSD-3-Clause, with
  `FREEDOOM-COPYING.txt` alongside). The page loads that file at boot and calls
  `setFallbackStrings`, and `Finale.borrowed` says when it was used. Without the file, the text
  screens are skipped, and MAP30 goes straight to the cast call.

id's text is never reproduced in this repository.

## Tests

All tests are plain Node scripts on the real engine (`DirectTransport` with `memory://`
databases), running real Freedoom maps. Run them after every change, on both WADs where they take
`WAD=`:

| Script | Covers |
| --- | --- |
| `sql-smoke.mjs` (`npm test`) | Schema, a map load, walking, firing, doors, frames, BSP vs window-function clipping, visplanes, spectre fuzz flag, sounds. |
| `weapons-test.mjs` | Rocket launcher, plasma, BFG, chainsaw, berserk, super shotgun, and the SQL cheats. |
| `specials-test.mjs` | Hanging bodies, boss deaths, Keen, MAP07, the Icon of Sin, arch-vile, pain elemental, revenant, mancubus. |
| `physics-test.mjs` | Crushers, 3D aiming, sound propagation, infighting, vertical physics, lost souls, power-ups, the automap rules, cheat parsing, map order, IDCLIP. |
| `finale-test.mjs` | Every text screen and ending, the cast call, the bunny scroll, the id-WAD layouts and the fallback text. |
| `intermission-test.mjs` | Pars, counting and sounds, skipping, the after-stats flow, the episode-map animations, the secret routes. |
| `savegame-test.mjs` | Plays, saves (through JSON), plays on, loads: every saved row comes back exactly; new ids don't collide; the game runs on; other versions are refused. |
| `statusbar-test.mjs` | The face's rules (pain levels, turn faces, ouch, rampage, grin, god, dead) headless; the attacker angle and the death camera in Firebird. |
| `light-test.mjs` | Light diminishing against DOOM's fixed-point arithmetic: every `zlight`/`scalelight` entry, walls, sprites and flats over a sweep of light levels and distances in both details, `extralight`. |
| `automap-test.mjs` | The automap's window: opening scale and limits, following, zoom per tic, panning within the level, the whole-level view, ten marks, the grid on BLOCKMAP cells, the messages. |
| `pwad-test.mjs` | A PWAD built in memory (map, flat, sprite, music, DEHACKED) over Freedoom: what replaces what, in the directory and in Firebird; loading twice into one database. |
| `dehacked-test.mjs` | Freedoom's lump (pars, cheats, its seven frame patches applied), a patch with every kind of block (patched things and pickups, the Misc rules in play, respelt cheats, par times), and a patch to the frame tables played out: a faster imp, a moved action, a weapon's frames, a reaction time, frame 966's overflow. |
| `demo-test.mjs` | A recorded demo (through JSON) replays into the same game, row for row; a third run too; another seed diverges; `P_Random` walks rndtable from its index, one draw for `P_Random() & n`; thing ids repeat across loads. |
| `lmp-test.mjs` | DOOM's `.lmp` format read and written (v1.9, v1.2, longtics); each demo in `scripts/fixtures/lmp` played against vanilla's trace (from the oracle, `scripts/oracle`), ratcheted by `baseline.json`: no demo may fall out of step earlier than it did; the scripted walk keeps the player in step throughout; the fixed-point functions (FixedMul, FixedDiv, R_PointToAngle2, the side tests) against known values; R_PointInSubsector in 16.16 and the BLOCKMAP lump as loaded; and where a fixture has `NAME.mobjs` (the oracle's list of every thinker at some leveltimes), the port's thinkers one by one against it: the same order, each mobj's position, angle, health, state and tics. |
| `menu-test.mjs` | The title loop; menu navigation, remembered cursors, New Game → episode → skill, Nightmare's question, options and sliders, Load/Save, Quit, Read This!, coordinates, and every graphic present in both WADs. |
| `compare-renderers.mjs` | BSP and brute-force renderers agree, column by column. |
| `engine-hunt.mjs [rounds] [pages]` | Starts the page over and over, PAGES at a time, in `BROWSER` (WebKit by default), and reports any engine that stops: for WebKit's occasional `Out of bounds memory access`, on a page built over a debug engine (`FIREBIRD_WASM_DIR`). The **Engine hunt** workflow runs it on GitHub's runners. Not a test. |
| `sight-bench.mjs [maps] [pairs]` | `P_CheckSight` both ways, `SIGHT_BSP` (DOOM's walk of the BSP) against `SIGHT_FX` (the lines in the blocks along the sight line): every pair of monsters and players `REJECT` lets through, whether they agree and how long each takes (`WAD=`). With no maps it is `npm run test:sight`. |
| `think-bench.mjs [maps] [tics] [runs]` | Times `THINKER_LIST`, the query that finds this tic's thinkers, inside the engine, after some tics of play on each map (`WAD=`). Not a test. |
| `frame-bench.mjs [maps]` | Times `FRAME_WALLS`, `FRAME_SPRITES`, `FRAME_SECTORS` and `DOOM_TIC` with every monster awake, from eight spots per map looking four ways (`WAD=`, `VIEWS=`, `REPS=`). Not a test. |
| `all-maps.mjs [wad]` | Loads, tics and renders every map, and checks a teleporter on each. |

CI (`.github/workflows/pages.yml`) runs all of them except `all-maps`, then builds and deploys to
GitHub Pages.

## Firebird gotchas (each one cost real time)

- **`db.exec` splits on `;`.** Wrap an `EXECUTE BLOCK` in `SET TERM ^ ;` … `SET TERM ; ^`, or send
  it with `db.query`.
- **256 contexts per statement.** One `EXECUTE BLOCK` can't hold more than about 256 `INSERT`s.
  Bulk inserts don't need one: `insertRows` and `restoreGame` use `db.execBatch`, one statement
  prepared once and run for every row in a single call (Firebird's `IBatch`).
- **CTEs are inlined, not materialised.** A recursive or reused CTE gets recomputed per reference.
  Use PSQL generator procedures (`SUSPEND` in a loop) instead.
- **Join order matters.** A plain join to `screen_cols` once took 65 s. Pin the order with
  `LEFT JOIN` or `LATERAL`.
- **Name clashes.** PSQL variables and columns share a namespace in expressions: qualify columns
  (`t.x`) and prefix variables (`:x`) inside SQL statements.
- **`FOR SELECT` cursors are stable** (Firebird 3+): they don't see rows changed after they
  opened. `STATES_THINK` re-checks each thing's state is still due before it moves it on. Otherwise a
  monster killed earlier in the same tic walks on with negative health.
- **A thing acts when its state ends** (`state_tic`, indexed): a monster asleep in A_Look looks
  as often as its spawn state's tics say (10 for most), as in DOOM.
- **`CHAR(n)` comes back padded**, and `IIF` over two string literals of different lengths pads
  the shorter one (`TRIM` it). `MINVALUE`/`MAXVALUE` return `NULL` if any argument is `NULL`.
- **Evaluation order isn't guaranteed.** Guard divisions with `NULLIF` even when a `WHERE` "should"
  have filtered the zero.
- **A fractional double doesn't survive a trip through text.** Firebird can parse
  `216.47363339883418` back one bit off when it's written into the SQL as a literal (about one
  value in ten). Bind it as a parameter instead: `firebird-wasm` 0.4 and later binds a number in
  binary where the column is a double or an integer, and it lands exactly. (Before 0.4 parameters
  travelled as text too, and saves sent fractions as `m * POWER(2e0, e)`.)
- **Procedure parameters can have defaults** (`src INTEGER = NULL`), which keeps old call sites
  working.

## Tooling gotchas

- The native `esbuild` binary can't spawn in some sandboxes, so the build uses `esbuild-wasm`.
- `.sql` files are imported as text by the build.
- The Worker runs `firebird-wasm`'s build without threads (`firebird-embedded-st`, `threads:
  false`; the Node tests load the same one). It needs no `SharedArrayBuffer`, so the page needs
  no cross-origin isolation, and neither GitHub Pages nor the dev server sends COOP/COEP. The page
  once had `coi-serviceworker.js` for that; `openDatabase` unregisters it where a browser still
  has it.
- The game loop pauses while `document.hidden`, which includes the desktop app's browser pane when
  it's hidden. Verify live behaviour with the pane visible, or drive the state machines headless.
