# Roadmap: what's missing

What vanilla DOOM does that Firebird DOOM doesn't yet. Each open item says where it would go. For
how things fit together, see [ARCHITECTURE.md](ARCHITECTURE.md). Keep this list current: strike
items as they land, and add what you find missing.

## Still open

The vanilla features are all done, including those a second pass through `g_game.c`,
`d_main.c` and `m_misc.c` found missing. What's left is engineering, two steps toward exact
fidelity (DOOM's frame tables, then its `.lmp` demos), and things for players around the game:

- **Performance** of `FRAME_WALLS` (Rendering): ~14.5 ms a frame under Node over E1M1–E1M3 and
  E2M2 (from ~26; ~18.8 before `RENDER_WALLS_SEEN`, below), nothing at all while standing still. The plan's three steps are done or measured out; what's left is the
  engine's own work (~17 ms: the BSP walk, the projection, the clip), with the ideas tried
  written there.
- **Deploy the relay** (Multiplayer): `worker/relay.js` is written and tested (room codes, TURN
  credentials); it needs a Cloudflare account, a TURN key and `RELAY_URL` set for the site
  ([worker/README.md](../worker/README.md)). Then a check of TURN between two real networks.
- **Run the id-WAD checks** (Screens): `WAD=/path/to/doom.wad npm run test:intermission` (and
  `test:finale`, and the same with `doom2.wad`) checks DOOM I's episode maps and the endings
  against id's own WADs; nobody has run it yet. Then decide whether DOOM I's endings should
  borrow Freedoom Phase 1's text, as DOOM II's borrow Phase 2's.
- **A WebAssembly trap in WebKit** (Engine): in a few co-op runs out of a dozen on CI, a page's engine stops
  with `Out of bounds memory access` while a second page starts; 30 paired starts didn't repeat it.
  It isn't only a second page: on 10 November the browser test's one page trapped the same way while
  starting, before the title (a rerun passed). On 11 November a WebKit page process crashed outright ("Target crashed") in the browser test's command-line section, a load after `?warp`; a rerun passed. A source-mapped build of `firebird-embedded-st` would
  say where; it may be WebKit's or the engine's. Both page tests reload such a page once, with a
  warning.
  - **More often:** WebKit's first co-op connection sometimes never opens: the host waits at
    "Connecting…" while the guest has sent its reply. It was 5 of the last 40 Browsers runs (to
    10 December), against two engine traps. It can't be reproduced in this container, where WebKit
    connects no WebRTC at all.
  - **What the page does now:** both sides give up after a minute (`OPEN_TIMEOUT`) and say so,
    which a player can act on.
  - **What the test does now:** it makes a new invite once, with a warning.
  - **Still open:** why it hangs. The give-up message now carries `connectionReport`: ICE's and
    the connection's states, and each side's candidates by type. So the co-op test's warning on CI
    will say what a hung connection was waiting for.
- **Safari itself, pointer lock and touch** (Tooling): Firefox and WebKit are in CI now; a manual
  pass on a Mac and an iPhone would cover what headless engines can't.
- **Original `.lmp` demos** (Simulation): playing id's and the community's demos needs the frame
  tables above (done) and DOOM's fixed-point physics, bit for bit. What stands in the way is in the
  README (*Simplifications*, "What's still not vanilla"): doubles and radians for 16.16 and BAMs
  (but for the player's movement), `rndtable`'s draws in DOOM's order everywhere, the blockmap's
  order for monsters, `P_DamageMobj`'s thrust. A stretch goal; it marks where full
  fidelity ends (the README lists "no `.lmp` demos" as a deviation). *Under way*, in phases
  (under **Simulation** below: *Original `.lmp` demos, in phases*): phases L0, the yardstick,
  L1, DOOM's random numbers, L2, the player in fixed point, L3, the map as DOOM spawns it
  and its thinkers' order, L4, the monsters' sight and walk, L5, the attacks, and L6, the world,
  L7, playing them on the page, L8, netgames, and L9, netgames through a level's end, are done.
  Left: someone with id's WADs running `WAD=/path/to/doom.wad npm run test:lmp` against their
  demos.
- ~~**Host migration**~~ (Multiplayer; not vanilla, asked for). Done: the host links the guests to each
  other as a game starts, passing their codes along. When the host goes, the lowest-numbered player
  still in the game takes over (`Lockstep.lost` in `src/net.js`): it gathers the tics the others
  had and the commands they'd made for the tics after, and goes on from the last tic any of them
  had. The old host can be invited back. Before: every command went through the host, so the host
  leaving ended the game for everyone.
- **The simulation's speed** (Simulation): measured in the page (headless Chromium, walking E1M1),
  a frame's `doom_tic` was 14–124 ms and `frame_walls` 6–40 ms, both in the engine's Worker,
  against 1–5 ms of drawing on the page's own thread – so it's the simulation that holds frames
  back. `scripts/sql-profile.mjs` times its parts inside the engine. Over 900 tics of E1M1–3 (in
  Node, the player walking and firing) a tic was 13.7 ms: sleeping monsters' `A_Look` 3.8 ms (a
  `P_CheckSight` each, 550 µs: the BSP walk, a query a subsector), the player's move 2.3 ms
  (`P_TryMove`, `P_CheckPosition`), `P_PlayerThink` 1.1 ms, `A_Chase` 1 ms a call. Two fixes so
  far, 13.7 → 11.6 ms: `P_LookForPlayers` asks the angle before the sight (the same answer: the
  sight changes nothing), and `P_CheckPosition`'s lines come block by block by the blockmap's key
  (a range on `bx` read whole columns), 300 → 140 µs. Then P_CrossSubsector reads a subsector's lines
  from `SS_LINES` (made at the map's load) instead of joining four tables, and the sectors' heights
  only for a line the sight line crosses: a sight check past REJECT on E1M2 2.3 → 1.5 ms (it walks
  some 57 nodes and 20 subsectors). And P_SlideMove's traverses read a line's sectors only when
  it's two-sided and crossed (a slide 1.66 → 1.54 ms; its three traverses about 0.3 ms each, each
  `P_TryMove` about 0.4). Profiled again, a tic of the same run is 9.3 ms. `P_CheckPosition` hands
  back the sector it found where the thing would stand, so the moves (the player's, a monster's, a
  missile's) don't walk the BSP for it a second time: a `P_TryMove` 0.3 → 0.22 ms. Tried and not
  kept: skipping a node's side whose box (the WAD's, 2 units wider) the sight line's box doesn't
  reach – the same answer on all 16,981 pairs of things REJECT lets through on ten maps of both
  WADs, but slower (1.27 against 1.16 ms a check: few sides skipped, a wider row read for every
  node); and the walk as a loop with its own stack (no faster). A sight check's cost is the
  engine's per statement: some 10 µs a node (a key lookup, two side tests, a call) and 20–25 µs a
  subsector, ~57 nodes and ~20 subsectors a check. The sight check itself is done.
  `SIGHT_FX` takes the lines in the blocks along the sight line (`LINE_BLOCKS`), column by
  column, through `P_CrossSubsector`'s tests: 0.63–0.72 ms a check against the walk's 1.13–1.25.
  Two of the walk's quirks found on the way leave the answer to it (`SIGHT_BSP`):
  - a line crossed near its end, or near the looker or the target: the walk may not reach its
    subsector, so a wall's end on the sight line doesn't block in DOOM;
  - a looker whose x is a horizontal node's y, behind it, with the sight line crossing it within
    its box: `P_DivlineSide`'s slip sends the walk down the front, so DOOM's monster sees through
    a step.

  All 168,824 pairs on every map of both WADs agree; `npm run test:sight` keeps a few maps'
  worth. A tic gains less (11.5 → 11.1 ms on E1M1–3): most looks end at `REJECT` or the field
  of view. The thinkers' list is done:
  `THINKER_LIST` reads who has something to do from indexes now: the state's end, the kind,
  an expression index on moving, sliding or falling (`THINGS_MOVING`), the floaters' types and
  the lights' sectors. That takes 0.2 ms, where a scan of every thing joined to its type took
  0.7–1.6 ms (`scripts/think-bench.mjs`). A tic of E1M1–3 is 9.3 → 9.0 ms; the new index costs
  a little on every write of a thing's momentum. Found on the way: a procedure's plan is made
  when it's compiled, at `createSchema`, over empty tables. That is the right plan for most of
  `game.sql`: compiled again over a loaded map, a tic took 33 ms instead of 9. It wasn't the
  right plan for this list, so the list's plans are pinned with `PLAN`. Moving the rasteriser off the main thread, as once planned here,
  would save only its 1–5 ms; the page already waits on the engine without blocking.
- ~~**A debug build of firebird-wasm**~~ (Engine). Done, for the WebKit trap above, on
  electric-firebird's `debug-build` branch: `build.sh --debug` builds with assertions,
  function names in stack traces and `SAFE_HEAP=2` (bounds-checked loads and stores), and
  `FIREBIRD_WASM_DIR` builds the page on it.
  - **Not `SAFE_HEAP=1`:** that level also stops on the misaligned access the engine makes as it
    starts.
  - **Checked so far:** it passes the browser test in Chromium and WebKit, and 60 WebKit page starts
    here didn't trap.
  - **First hunt, 4 December** (the **Engine hunt** workflow, WebKit on GitHub's runners): no
    engine stopped, either in 120 page starts (60 rounds of two) or in six whole co-op runs, host
    migration included.
  - **What that leaves open:** the trap may not happen on the debug engine, which is slower and
    compiled with other optimisations, or it may have gone with a newer WebKit (it was last seen on
    11 November). If it comes back, run the hunt again, with more rounds.
  The fixed-point helpers are written out where they're called as `game.sql` loads
  (`src/sql-inline.js`): a PSQL function call was most of their cost (a line-side test 12 µs as
  nested calls, 5 written out). A tic of E1M1–E1M3 went 11.1 → 9.5 ms, and MAP01–MAP03 9.7 → 8.6,
  alternate runs, the game bit for bit the same. Left on the player's move (2.3 ms a tic in that run, most
  of it `P_SlideMove`'s three traces, each ~350 µs): DOOM tests a trace against a line's infinite
  extension, so a box test can't cut the lines a trace considers without changing the game.
- **Declined extras**, noted where they come up: random sound pitch, the OPL3's rhythm mode and
  4-operator channels, a frag limit and obituaries (none of them vanilla 1.9).

Everything else below is done.

## Game flow and menus

- ~~**F12, the spy key.**~~ Done: `G_Responder`'s `displayplayer`, which the second pass through
  `g_game.c` had missed. In co-op, or in a demo you loaded, it cycles the view through the players
  in the game. The status bar, automap, messages and sound stay `consoleplayer`'s. In deathmatch
  it does nothing unless the demo is your own (`singledemo`).

- ~~**Rewind.**~~ Done (not vanilla, asked for): Backspace goes back about a second a press, as far
  as half a minute, alone in a level (not in a netgame or a demo). `src/rewind.js` makes snapshot
  tables from the schema's own columns; `REWIND_TAKE` copies a save's worth of rows inside the
  engine every 35 tics (the walls' and lines' changed rows only, kept by triggers), `REWIND_BACK`
  writes the newest at least a second old back and drops what came after. Past tics can be read
  in the SQL console (`SNAP_THINGS` and the rest). A capture through the save code would have
  cost 30–90 ms in the page, one round trip a table; inside the engine it's one.

- ~~**Playwright past 1.56.**~~ Done: 1.63, whose Chromium (build 1243) is the container's, so the
  page tests run here without `CHROMIUM=`, and which installs its browsers on Ubuntu 26.04, so both
  workflows run on `ubuntu-latest`. Firefox 155 and WebKit 26.6 in the browser matrix, and each
  found something: WebKit 26.6 starts its audio "interrupted", which the page's unlock didn't
  resume (it resumes any state but running now: Safari's after a call too); Firefox 155 gathers
  no WebRTC candidates on a page from http://localhost, so the co-op test opens Firefox's pages
  at 127.0.0.1.

- ~~**Voodoo dolls.**~~ Done: `INIT_MAP` spawns a body at every start of a player's number (not in
  deathmatch), the last the player's own, the others dolls (`THINGS.DOLL_OF`) in the thinkers'
  list where their starts are. `damage_thing` hands a doll's hurt to `damage_player`, which now
  takes the body hit and judges death by that body's own health; a doll moves as a body of its
  player (pickups, lines, the player's ticcmd deciding when it stops, the body's run frame reset as
  vanilla resets `player->mo`'s), never with the player's noclip; telefrags and crushers reach it.
  `map01-doll` keeps step with vanilla for all 517 tics.

- ~~**A co-op wait that timed out once.**~~ Explained: the test gives player 2 a deathmatch frag by
  writing the damage into each page's database, outside the ticcmds, and when the two pages take it
  on different tics the next checksum stops the game ("out of sync at tic 35"), as it should; the
  host then never says "Out of it". The wait after the guest leaves now takes that too. (The
  test's new report of both pages on a timeout is what showed it.)

- ~~**Demos for the code no demo reaches.**~~ Done: eight fixtures on PWADs (MAP01 with the
  monsters at the foot of the stairs, MAP30 with the start before the Icon), all in step with
  vanilla in every column, after fixing what they found: the mancubus's spread turned after
  `P_SpawnMissile`, `A_Fire` and `A_VileTarget` in 16.16, `A_VileChase` as `PIT_VileCheck` walks
  the blockmap (and a raised corpse with no target), `A_Tracer` in BAMs, `A_BrainSpit` as
  `P_SpawnMissile`, and the cubes' flight through walls. `scripts/lmp-one.mjs` plays fixtures
  alone, `scripts/lmp-mobjs.mjs` sets their thinkers beside vanilla's at chosen tics, and
  `lmp-rnglog` takes the PWAD fixtures too.

- ~~**The keys as `G_BuildTiccmd`'s.**~~ Done (`src/ticcmd.js`): `sidemove`'s 24 (40 running) for a
  strafe, `angleturn`'s 320 for the first five tics a turn key is held (`turnheld`, `SLOWTURNTICS`),
  then 640 (1280), and the keys, the stick and the mouse summed before `MAXPLMOVE`; the turn
  was 0.07 radians a tic before (vanilla's 640 is 0.0614).
- ~~**DOOM's frame tables.**~~ Done in seven phases (under **Simulation**: *DOOM's frame tables, in
  phases*): `info.c`'s states in a table every thing and weapon steps through, DEHACKED Frame,
  Pointer and Weapon patches applying.
- ~~**Rejoining a netgame.**~~ Done: a guest who leaves is out (`D_QuitNetGame`: their body stays,
  `PLAYER.IN_GAME` 0, monsters and `A_BossDeath` pass them by) and the rest play on. Not vanilla:
  the host can invite them back, sending the game at its last tic as a save, and the lockstep
  goes on from there. At a new level an out player gets no body and no draw for their start
  (`P_SpawnMapThing`), and the intermission passes them by (`WI_fragSum`, the screens' loops);
  coming back there, they're reborn at their start.
- ~~**Pause and save in a netgame.**~~ Done: the ticcmd's ninth value is `BT_SPECIAL`
  (`SPECIAL_PAUSE`, or `SPECIAL_SAVE` + the slot, in `net.js`), with no fire, use or weapon change
  that tic; `netTics` acts on it as `G_Ticker` does. A pause stops the world on every peer while
  the tics go round; a save writes the same game into the same slot in every browser after that
  tic, the saver's description there and NETGAME elsewhere. F3 and F9 refuse, as in DOOM.
- ~~**Loading a netgame.**~~ Done (`-loadgame`): the panel's **Start from** picks one of the
  host's saves; it goes gzipped in the start message (`packSave`), each guest checks it and every
  peer restores it before the first tic (`startMap`'s `restore`). `restoreGame` now refuses a save
  whose tables or columns this version doesn't have, or whose rows aren't whole.
- ~~**The launch options in a game alone.**~~ Done: **No monsters**, **Respawn** and **Fast**
  beside Skill, for this visit (as a command line is for one run); a change starts a new game on
  the map, the game keeps them from level to level, and a demo records them in its header and
  plays back with them. The command line below can set them too.
- ~~**A command line.**~~ Done (`src/cmdline.js`): URL parameters for `-warp` (map names,
  DOOM's numbers or IDCLEV's digits), `-episode`, `-skill` (each starts a game, as autostart did),
  `-nomonsters`, `-respawn`, `-fast`, `-nomusic`, `-nosfx`, `-nosound`, `-iwad`, `-record`,
  `-playdemo`, `-timedemo` (a demo tic a frame, timed: the frames a second of the whole page) and
  the netgame panel's `-deathmatch`, `-altdeath`, `-timer`. `-file` and `-deh` stay with the
  file pickers: a URL can't hand the page a local file.
- ~~**Gamepads.**~~ Done (`src/gamepad.js`): the first pad's left stick or d-pad as DOOM's
  digital joystick, buttons 0–3 as `joybfire`, `joybstrafe`, `joybspeed`, `joybuse`; the menus
  step on it with `M_Responder`'s joywait (button 0 Enter, 1 Backspace), and a button on the
  title opens the menu. A second stick (turning on the right, as modern ports do) isn't
  vanilla, and would be asked about first.
- ~~**Key bindings.**~~ Done (`src/keys.js`): `default.cfg`'s ten keys, two slots each, set
  in the **Keys** panel (click, press; Esc leaves it, Backspace empties it), remembered; a key
  does one thing, and the page's own keys can't be taken. DOOM's strafe key (Alt) came with it:
  held, the turn keys and the mouse strafe.
- ~~**Skill levels.**~~ Done: the **Skill** setting, with spawn flags, half damage and double ammo
  on 1, and Nightmare's fast monsters, instant reactions, respawning and no cheats on 5.
  Dropped items give half (`MF_DROPPED`), as in vanilla.
- ~~**Main menu, new game and episode select.**~~ Done ([src/menu.js](../src/menu.js)): the
  title loop, the main menu, episode and skill select, Options, Read This!, Quit. Screen Size and
  Load/Save are done too, and the demos between the title pages (`D_DoAdvanceDemo`): DOOM's own
  `.lmp` files can't be replayed (see Demos), so the port plays its own, recorded by a scripted
  player (`npm run attract`) for the bundled WADs.
- ~~**Save and load.**~~ Done ([src/savegame.js](../src/savegame.js)): six IndexedDB slots per WAD
  from the menu. A save is a JSON snapshot of the live tables. Quicksave and quickload
  (F6/F9) too, and exporting and importing a WAD's saves as a file.
- ~~**Demos.**~~ Done ([src/demo.js](../src/demo.js)): record a level, play it back, download it
  or load it as a JSON file. The simulation is deterministic: `P_Random` is DOOM's table, from the index in
  `GAME.RNG`, and thing ids restart on every load. Not possible: DOOM's own `.lmp` demos. They
  need a bit-identical simulation (fixed point, the 256-entry random table consumed in the same
  order), and this is a re-implementation. The title loop plays the port's own demos instead.
  Demos go on from level to level, as DOOM's do.
- ~~**The end of the game.**~~ Done: as in vanilla, Doom I's E?M8 ending is the end of the game.
  Its picture stays until the menu starts a new game, and Doom II's cast call loops.
- ~~**The function keys.**~~ Done: `M_Responder`'s F1 help, F2 save, F3 load, F4 sound volume,
  F5 detail, F7 end game, F8 messages, F10 quit and F11 gamma, each with its sound and message,
  through the menu's entry points (`openReadThis`, `openSave`, …).
- ~~**Mouse buttons 2 and 3.**~~ Done (`src/mouse.js`): button 2 held strafes (the X, and the
  turn keys), button 3 walks, a double click on either uses, all clamped to `MAXPLMOVE`; the
  mouse's Y walking (`mousey`) is the **Mouse moves forward** setting, off by default.

## Simulation (`sql/game.sql`)

### DOOM's frame tables, in phases

**Where it stands.** A thing's behaviour is a mode, `things.st` (idle, chase, attack, pain, dying,
dead, and a few of its own: charge, heal, fly…), with a countdown (`st_tics`, `st_len`) and a
frame letter. Each mode's frames come from strings per type (`thing_types.walk_fr`, `atk_fr`,
`pain_fr`, `death_fr`; `src/thinginfo.js`), and the walking frames are animated by the renderer
(`render.sql`: a frame every 6 tics, offset by the thing's id), not by the simulation. The
movement, the aiming, the damage and the sounds follow `p_enemy.c` (38 of its action functions
are named in `game.sql`), but a zombieman's attack, say, isn't S_POSS_ATK1–3's 10 + 8 + 8 tics,
and the weapons run on the player's own timers (`attack_tics`). So DEHACKED's Frame, Pointer
and Weapon blocks are skipped (`dehacked.js` says so per block), and what an action does can't
be moved to another frame.

**Where it goes.** `info.c`'s two tables, as SQL: `states` (each frame's sprite, frame letter,
full-bright bit, tics, action and next state) and `mobjinfo`'s state columns on `thing_types`
(spawnstate, seestate, painstate, meleestate, missilestate, deathstate, xdeathstate,
raisestate). A thing holds its `state` and its `tics` left; `P_SetMobjState` and the thinker's
countdown (`P_MobjThinker`) run in SQL, and an action is called by name when its state is
entered, as in DOOM. The renderer draws the state's own sprite and frame.

**Phase 0: the licence, and the data.** *Done:* the table is kept in a file of its own under
GPL-2 (`src/states.js`, made by `npm run gen-states` from Chocolate Doom 3.1.0's `info.c` and
`info.h`); 967 states in the `states` table, each thing type's eight on `thing_types` (by map
number, or `MOBJ_TYPE` in `thinginfo.js` for the projectiles and effects), and `npm run
test:states` checking them. The plan as it was: The repo is MIT. `info.c` is id's code, GPL-2 since
1999; its ~967 states with their action names are a table of id's code, not a handful of facts
(the hit points and speeds already in `thinginfo.js` are). Before any of it lands, the owner
picks one: relicense the repo to GPL-2 (DOOM ports usually are); keep the table in a file of its
own under GPL-2 (`src/states.js`), which makes the site as a whole GPL when it ships; or
describe the states afresh from watching the game, which is slower and loses the exactness this
is for. Then: `states` and the mobjinfo state columns in `schema.sql`, loaded at startup like
`thing_types`. Test: the counts, every `next` a state that exists, every action one the port knows
or a no-op, and spot checks against the source (S_POSS_ATK1 is POSS E, 10 tics, A_FaceTarget).
Changes nothing that plays.

**Phase 1: the machine.** *Done:* `things.state` and `state_tic` (indexed), `SET_STATE`,
`STATE_ACTION` (A_Scream and A_Fall so far) and `STATES_THINK` in `WORLD_TIC`; `MONSTERS_THINK` skips a
stated thing, and `FRAME_SPRITES` draws its state's frame. ~5 µs a tic with nothing due. One thing
for phase 2: `MONSTERS_THINK` also moves things (momentum, falling), so a stated thing stands still
until that part runs for it too. The plan as it was: `things.state`, `things.tics` and an indexed `things.state_tic` (the
tic its state ends, so a tic touches only the things whose state ends then, as the "idle things
think every 8 tics" rule does now: per-thing countdowns in PSQL would cost every tic). A
`SET_STATE` procedure follows `next` through 0-tic states and calls the actions; a thing with a
NULL state keeps today's rules, so nothing moves yet. `FRAME_SPRITES` draws a stated thing's
state. Test: a thing set to a state walks the table's chain with the table's timings, tic by
tic, and a frame-bench run shows what it costs.

**Phase 2: the monsters, family by family.** *Under way.* The first families are done: the zombieman,
the shotgun guy and the chaingunner, then the imp (A_TroopAttack, `A_MELEE_MISSILE`, which A_HeadAttack and
A_BruisAttack will share), then the demon and the spectre (A_SargAttack; `states.fast` marks
S_SARG_RUN1–S_SARG_PAIN2, whose tics `SET_STATE` halves with -fast or on Nightmare), then the lost soul (A_SkullAttack;
P_XYMovement for MF_SKULLFLY (now `XY_MOVEMENT_MOBJ`), 262144 in `things.flags`; `STATES_THINK`'s
P_ZMovement floats fliers and bounces a charging skull; `P_CheckMissileRange`'s per-type rules),
then the cacodemon (A_HeadAttack). The loader works a state's mode out from the death chains first:
a corpse's last frame is also the spawn state of the map's dead-monster decorations, and was
'idle' until the cacodemon's test found it (corpses that could be shot, and that the arch-vile and
Nightmare passed over); `ADOPT_STATES` mends such corpses in a save; then the barons (A_BruisAttack; the baron's A_BossDeath in S_BOSS_DIE7), then the cyberdemon and the spider mastermind (A_CyberAttack, A_Hoof, A_Metal, A_SpidRefire; their A_BossDeath at the end of 110 and 130 tics of dying), then the SS guard, Keen (A_KeenDie), the pain elemental (A_PainAttack, A_PainDie; souls spat in the state pass fly their first step that tic, as a new thinker does), the mancubus (A_FatRaise, A_FatAttack1–3) and the arachnotron (A_BspiAttack, A_BabyMetal), then the revenant (A_SkelWhoosh, A_SkelFist, A_SkelMissile) and the arch-vile (A_VileChase with PIT_VileCheck's reach and room, A_VileStart, A_VileTarget, A_VileAttack; its fire, MT_FIRE, stays on the old rules until phase 3) (`thinginfo.js`'s `ON_STATES`; `thing_types.on_states`) spawn
into their spawn state, partway in, with mobjinfo's reaction time, and run on A_Look, A_Chase,
A_FaceTarget, A_PosAttack, A_SPosAttack, A_CPosAttack, A_CPosRefire, A_Pain, A_Scream (the random
cries), A_XScream and A_Fall, each a procedure of its own; `DAMAGE_THING` sends them into their
pain, death and xdeath states (MF_JUSTHIT, the `&3` tic cut), and the arch-vile raises them through
their raise state. Each state carries a `mode` the loader works out from mobjinfo's chains (idle,
chase, attack, pain, dying, dead, raise), copied into `things.st`, so the code that asks "can it be
shot, is it a corpse" works for both kinds. `STATES_THINK` lets a stated walker tossed into the
air fall (P_ZMovement). `ADOPT_STATES` moves an old save's zombies onto the table. Phase 2 is done. The plan as
it was: zombieman, sergeant and chaingunner first
(A_Look, A_Chase, A_FaceTarget, A_PosAttack, A_SPosAttack, A_CPosAttack, A_CPosRefire, A_Pain,
A_Scream, A_XScream, A_Fall), then the imp, the demons, the lost soul, the cacodemon, the barons,
the bosses, and DOOM II's. Each action's body is the code already in `MONSTERS_THINK`
(`look_for_player`, `new_chase_dir`, `p_move`, `hitscan`, `monster_missile`), moved under its
name; each family leaves its mode code behind when it moves. Test (a `states-test`, or in
`physics-test`): a monster woken in front of the player goes through the table's states with
its timings (the zombieman's 10 + 8 + 8 tics to fire), pain and death take its painstate and
deathstate (xdeath when gibbed), and the existing behaviour tests still pass.

**Phase 3: everything else that animates.** *Done.* The projectiles are done (ON_STATES 9000–9008):
`MISSILE_CHECK` (PIT_CheckLine for a missile, with the ceilingline's sky), `MISSILE_TRY` (PIT_CheckThing and
the move), `EXPLODE_MISSILE` (P_ExplodeMissile), `CHECK_MISSILE_SPAWN` (P_CheckMissileSpawn), `MISSILES_THINK`
(P_XYMovement's half moves, P_ZMovement), A_Explode, A_BFGSpray and A_Tracer; a missile spawned in the state
pass moves that tic. Two changes from the old rules: a missile bursts on a sky ceiling (DOOM's P_ZMovement)
instead of vanishing, and starts at its shooter rather than a body's width ahead. Then the boss brain (88), its spitter (89), its cubes (9009, MF_NOCLIP: MISSILES_THINK flies them through walls)
and its explosions (9013, MT_ROCKETs): A_BrainAwake, A_BrainSpit (braintargeton and easy in `game.brain_on`,
`brain_easy`), A_SpawnSound, A_SpawnFly, A_BrainPain, A_BrainScream, A_BrainExplode, A_BrainDie. Then the effects:
puffs (`SPAWN_PUFF`), blood (`SPAWN_BLOOD`), MT_SMOKE (a new type, 9018), the fogs, the BFG's hits, the spawn
fire and the arch-vile's fire (A_Fire, A_StartFire, A_FireCrackle), with `thing_types.nogravity` for
MF_NOGRAVITY and P_ZMovement's 2-from-rest gravity. Then barrels (S_BAR, S_BEXP; the target a non-lethal hit sets credited with A_Explode). Then the items and
decorations (all of them: `thinginfo.js` adds every 'item' and 'decor' type to ON_STATES; the hanging ones
are MF_NOGRAVITY). Their frames cost about 1.2 ms a tic in `STATES_THINK` on a big map (MAP11: some 200 more
things cycling); a bulk MERGE of the plain frame changes and a fast path in the loop measured no better.
P_ZMovement's "off the floor" is now the top of a toss, marked MF_INAIR (1048576 in `things.flags`), not a
per-tic look at every thing's floor. Last, the player's body (type 1 in ON_STATES, MT_PLAYER's reaction time 0):
P_MovePlayer's S_PLAY_RUN1, P_XYMovement's S_PLAY, P_FireWeapon's S_PLAY_ATK1 and the flash's S_PLAY_ATK2 (with the
shot until phase 4 gives the weapons their frames), P_DamageMobj's S_PLAY_PAIN (painchance 255; the pain ends a
teleport's freeze) and P_KillMobj's death or xdeath (not solid; A_PlayerScream, DSPDIEHI in DOOM II below -50).
`PLAYER_ANIM` and `DAMAGE_PLAYER`'s immediate cries are gone; the body moves in `PLAYER_THINK`, so
`STATES_THINK`'s P_ZMovement passes it by. The plan as it was: Projectiles (and their explosions), the player's
own sprite (S_PLAY…), puffs and blood, barrels, the decorations and items, the teleport fog, the
arch-vile's fire and the boss brain's cubes and spawn fire. Then the renderer's own walking
animation and the frame strings in `thinginfo.js` go.

**Phase 4: the weapons.** *Done.* The player's two psprites (`ps_weapon`, `ps_flash`) as states:
A_WeaponReady, A_ReFire, A_Lower, A_Raise, A_GunFlash and each weapon's fire action at the
frames `info.c` gives them, the bobbing, and the renderer's psprite drawn from the state.
`attack_tics` goes. Test: `weapons-test` (both WADs) gains each weapon's fire cycle in tics
(the pistol's 4 + 6 + 4 + 5, the super shotgun's long reload).

How it landed:
- **Data:** `gen-states` also reads `d_items.c`: `WEAPONINFO` in `src/states.js`, the
  `weapon_info` table.
- **The player's psprites:** in `player` (`psp_state`, `psp_tics`, `psp_sx`, `psp_sy`,
  `flash_state`, `flash_tics`, plus `refire`, `attack_down`, `buttons`, `extralight` and `bob`).
- **The machine:** `SET_PSPRITE` (P_SetPsprite), `MOVE_PSPRITES` (P_MovePsprites, at the end of
  `PLAYER_THINK` and in P_DeathThink), `PSPRITE_ACTION` and the actions.
- **Firing and changing:** `CHECK_AMMO`, `FIRE_WEAPON`, `BRING_UP_WEAPON`, `SETUP_PSPRITES` (in
  `INIT_MAP` and `REBORN_PLAYER`), and `DAMAGE_PLAYER`'s P_DropWeapon.
- **The shots:** P_BulletSlope, P_GunShot and the P_SubRandom spreads; `AIM_TARGET` gives A_Punch
  and A_Saw their linetarget.
- **The HUD:** `HUD_ROW` returns the two pictures and the place. `hud.js` draws them, weapon
  then flash, and the view's light comes from the flash states' A_Light.
- **Old saves:** their retired columns (`attack_tics`, `attack_len`, `weapon_y`,
  `weapon_down`) are dropped as they load (`savegame.js`'s `RETIRED`), and `ADOPT_STATES` puts
  the weapon up and ready.
- **Not changed:** the weapon keys still choose as before (1 toggles the fist and chainsaw;
  3 picks the super shotgun only with 2 shells). DOOM's own rules in `P_PlayerThink` differ
  slightly and could follow.

**Phase 5: DEHACKED.** *Done.* Frame blocks (sprite, frame, tics, next state, bright), Pointer blocks
(an action moved to another frame), Weapon blocks' states and Thing blocks' state fields, in
`dehacked.js`, into the same tables. Freedoom's own Frame patches then apply (the log's "not
applied (no state tables in this port)" lines go). Test: `dehacked-test` gains a patch that
gives the imp a faster attack and another that moves an action, and checks both play out.

How it landed:
- **Applying:** `applyDehacked` patches copies of `src/states.js`'s tables (`STATES`,
  `WEAPONINFO`, `MOBJINFO`'s state columns) and returns them. The loader writes them into
  `states`, `weapon_info` and `thing_types`, and works out the states' modes from the patched
  chains.
- **What's read:**
  - Frame: Sprite number (`SPRITES`, now generated too), Sprite subnumber, Duration, Next
    frame, Unknown 1/2, and frame 966's overflow into weaponinfo[0];
  - Pointer: Codep Frame, from the actions as the game shipped;
  - Weapon: Ammo type and the five frames;
  - Thing: the eight frames and Reaction time (a new `thing_types.reaction_time`, which
    `SPAWN_THING` and `INIT_MAP` now read).
- **Map numbers:** a type moved by `ID #` keeps its base type's states.
- **Moved actions:** so they play as DOOM's, A_TroopAttack, A_HeadAttack, A_BruisAttack,
  A_CyberAttack, A_BspiAttack, A_SkelMissile and A_FatAttack1–3 name their own projectile
  (no longer the caller's type's), and play its seesound (`seeSnd` on the projectile types). The
  player's rocket and plasma do the same.
- **A fix it found:** two things in one spot made Firebird's ATAN2 refuse (0, 0). `ATAN2_SAFE`
  gives 0 there, as R_PointToAngle2 does, and every angle in `game.sql` goes through it.
- **Not supported:** Sound, Sprite and Text blocks, and BEX's [CODEPTR] (Chocolate Doom doesn't
  read it either).

**Phase 6: the cleanup.** *Done.* `st`, `st_tics`, `st_len`, `step`, the frame strings and the
per-mode code go; the README's "frame tables" deviation goes; what's still not vanilla (the
fixed-point arithmetic, P_Random's call order) is said, for the `.lmp` item after this.

How it landed:
- **The old rules:** `MONSTERS_THINK` (some 900 lines), WORLD_TIC's chase countdown, and
  DAMAGE_THING's and A_PainShootSkull's old-rules branches are gone; RENDER's frame-letter fallback
  too.
- **Old columns:** `things.st_tics`, `st_len`, `step`, `frame`, `sprite`, `think_tic` and
  `thing_types`' frame strings and old attack fields (`walk_fr`, `atk_fr`, `pain_fr`,
  `death_fr`, `death_sprite`, `bright`, `atk_kind`, `missile_type`, `dmg_hi`, `shots`, the
  revenant's `melee_*`) are dropped, and so are their fields in `thinginfo.js`.
- **Old saves:** they lose those columns as they load (`savegame.js`'s RETIRED).
- **`ON_STATES`:** every type but the markers.
- **`st` stays,** with a new meaning: SET_STATE's copy of the state's mode, kept for the many
  queries that ask "can it be shot, is it a corpse" without a join. It's written only by SET_STATE,
  SPAWN_THING and the respawns.
- **What DOOM checks by type, now by type:** the arch-vile's rules check MT_VILE (64), not an
  attack kind.
- **`atkSnd` is mobjinfo's attacksound:** A_Chase plays it before a melee attack, and
  A_SkullAttack as it charges. The shots' sounds are the actions' and the projectiles' own.
- **The lost soul's charge** does (P_Random() % 8 + 1) × its damage (DeHackEd's Missile damage).
- **The finale's cast call** plays from the state table: F_StartCast, F_CastTicker with its sound
  hacks, F_CastResponder, as a WAD's DEHACKED left the tables. It used to play frame strings.
- **A fidelity fix:** a Nightmare respawn's new body waits 18 tics (P_NightmareRespawn's
  reactiontime), as DOOM's does.

**Every phase**, because the simulation changes: the attract demos are recorded again (`npm run
attract`) and `DEMO_VERSION`, `NET_VERSION` and the save version go up; `npm run save-fixtures`
adds a save in the new shape, and `restoreGame` migrates the older ones (an old `st` mapped to
the type's spawn, see or death state). `p_random()` only, and an `ORDER BY` on every loop
whose order counts (CLAUDE.md, *Determinism*). The visual test's pictures change in phase 3
(the walking frames), and are taken again then.

### Original `.lmp` demos, in phases

A `.lmp` demo is only the ticcmds: it plays back right only if every tic comes out as vanilla's,
bit for bit, or the player walks into a wall a few seconds in and never recovers. So the port has
to compute what DOOM computes, the way DOOM computes it. Each phase brings one part of the
simulation over, and a yardstick measures how far into each demo the port stays in step.

**Phase L0: the yardstick.** *Done.*
- **The format:** `src/lmp.js` reads and writes demos. It reads the v1.9 header, the old v1.2
  one and Chocolate Doom's longtics. It writes angleturn's high byte as G_WriteDemoTiccmd rounds
  it, and turns a ticcmd into the port's (`portCmd`: forwardmove / 25 is the port's walk,
  angleturn << 16 a BAM).
- **The oracle:** vanilla itself, as Chocolate Doom 3.1.0 built headless (`npm run oracle`:
  `scripts/oracle/build.sh` fetches and builds it, never into this repo). It's unmodified: one
  MIT file of ours, `scripts/oracle/dump.c`, wraps G_Ticker at link time (`-Wl,--wrap`).
  After each tic it writes a line: leveltime, prndindex, the player's x, y, z, angle, momx,
  momy, health (16.16, BAM), the number of mobjs, and the sums of their x, y, z, health and
  state.
- **The fixtures:** `npm run lmp-fixtures` writes our own demos on Freedoom's maps (standing
  still on E1M1, a scripted walk, and the first 700 tics of each attract demo turned into
  ticcmds) and the oracle's trace of each, into `scripts/fixtures/lmp/`. CI needs neither
  Chocolate Doom nor SDL: the traces are committed.
- **The measure:** `scripts/lmp-sync.mjs` plays a demo through DOOM_TIC and reads the port's
  state in DOOM's units after every tic. For each field it finds the first tic it differs from
  vanilla's, and how long the player stays in step (x, y, z, angle, momentum and health all
  agreeing).
- **The ratchet:** `npm run test:lmp` fails if any demo falls out of step earlier than
  `scripts/fixtures/lmp/baseline.json` says. It reports when one stays in step longer, and
  `npm run test:lmp -- --update` raises the bar.
- **Where it starts:**
  - Standing still on E1M1, the port keeps step for all 350 tics, the player and the count of
    things alike. The monsters sleep, and nothing draws a random number that shows.
  - Every demo that moves falls out at tic 1. The momentum is 46400/65536 for vanilla's 46399
    (FixedMul truncates), and a sideways 17/65536 where the port has 0: `finesine[0]` isn't 0,
    since DOOM's tables are sampled half a step off.
  - Things' z, their health (an item's is 1000) and their states (P_SpawnMapThing's random
    tics) differ from tic 1.

**Phase L1: DOOM's random numbers.** *Done.*
- **The table:** `rndtable` (generated into `src/states.js` from m_random.c, loaded into the
  `RNDTABLE` table) and `prndindex` (`GAME.RNG`). `P_RAND256` is P_Random; `P_RANDOM` is the
  same draw over 256 and `P_RAND_AND(mask)` is `P_Random() & mask` in one draw (Firebird's
  `BIN_AND` evaluates its argument twice). The page's own randomness (wipes, quit messages,
  the intermission) never touches it, as M_Random's doesn't.
- **M_ClearRandom:** a new game starts at 0 (`loadMap`'s `seed`); the next level and the
  restart after a death carry on. A netgame starts at 0 for everyone.
- **The setup in DOOM's order:** `INIT_MAP` walks the map's things in order (`THINGS.MTHING`):
  each spawned thing's `P_SpawnMobj` draw (lastlook), then its random start into the spawn
  state, and a player start's draw where it lies among them (in deathmatch, after). Then
  P_SpawnSpecials: the light thinkers in sector order, each with its first count drawn.
- **The lights as DOOM's thinkers:** `LIGHTS_THINK` every tic, from the sector's `LFX` columns:
  `T_LightFlash`, `T_StrobeFlash`, `T_Glow`, `T_FireFlicker`, each drawing when DOOM's does.
- **The trace:** `dump.c` also writes the level as P_SetupLevel leaves it (leveltime 0), and the
  sync compares it before the first tic.
- **Where it stands:** on the idle E1M1 demo the random index agrees from the setup through all
  350 tics. The moving demos keep it 40–57 tics, until the first monster acts on a position that
  is already off (phase L2). Left for later phases: the things' z and health at spawn (L3), and
  the draws of actions the demos haven't reached yet (A_Look's sight-sound choice, P_SubRandom's
  order, the damage rolls) as L4 and L5 bring them over.

**Phase L2: the player in fixed point.** *Done.*
- **The numbers:** 16.16 sums as PSQL functions over BIGINTs that wrap as DOOM's 32-bit ints do
  (`FX_MUL`, `FX_DIV`, `FX32`), with tables.c's `finesine` and `tantoangle` (generated into
  `src/states.js`, loaded into tables). Positions and speeds stay DOUBLE columns, each a whole
  number of 1/65536ths, so they go to 16.16 and back exactly; an angle in radians is a whole BAM.
  p_maputl.c's and r_main.c's tests in 16.16: `POINT_ON_LINE_SIDE`, `POINT_ON_DIVLINE_SIDE`,
  `BOX_ON_LINE_SIDE`, `INTERCEPT_VECTOR`, `POINT_TO_ANGLE2` (`SLOPE_DIV`), `APROX_DISTANCE`,
  and `SECTOR_AT_FX` (R_PointInSubsector).
- **The BLOCKMAP:** the map's own lump, as P_LoadBlockMap reads it (origin, size, each block's
  lines in order, the 0 every list starts with), for the order P_CheckPosition and
  P_PathTraverse meet lines in. A map without one gets one built.
- **The ticcmd:** forwardmove and sidemove (25 a walk, 50 a run) and angleturn (a BAM >> 16)
  from DOOM_TIC's arguments.
- **P_PlayerThink's order:** P_MovePlayer (the turn, P_Thrust only on the ground), P_CalcHeight
  (bob, viewheight and deltaviewheight), the sector's specials, use, weapons, psprites; then the
  body's thinker: P_XYMovement (MAXMOVE, the halved steps, P_TryMove through P_CheckPosition –
  things, then lines in BLOCKMAP order, spechit crossed last first – P_SlideMove's three traces
  with P_PathTraverse and PTR_SlideTraverse, P_HitSlideLine, the stairstep, friction and
  STOPSPEED), P_ZMovement (step-up smoothing, gravity, the squat and "oof"); then pickups.
- **floorz and ceilingz:** the player's own, as P_TryMove found them; a moving sector clips the
  players at once (P_ChangeSector, P_ThingHeightClip), a teleport finds them where it lands.
- **Where it stands:** the scripted walk on E1M1 (turns, a run, a strafe, a wall, a lowering
  stair) keeps the player in step with vanilla for all 215 tics (`npm run test:lmp` asserts it).
  On the attract demos it does until a monster's hit (75 tics on E1M1, 512 on MAP01). Left:
  P_DamageMobj's thrust (L5); pickups happen where the player ends the tic, not in
  PIT_CheckThing at each spot tried; the player's thinker runs before the world's rather than
  in thinker order (L3); the page's own ticcmds (G_BuildTiccmd's 24/40 strafe and slow turn).

**Phase L3: the map as DOOM spawns it.** *Done.*
- **The spawn:** every mobj has mobjinfo's spawnhealth (an item's or a decoration's 1000;
  generated into `src/states.js`); things find their subsector as R_PointInSubsector does, in
  16.16 (one on a node line stood 8 units off); a player faces `ANG45 × (angle / 45)` and
  plays from the last start of its number.
- **The thinkers' order:** each thinker has its place in P_RunThinkers' list: the map's things
  in P_LoadThings' order with the player's body among them where its start is (in deathmatch
  after them), then P_SpawnSpecials' lights and doors in sector order, then everything made
  later as it's made. Each tic the players think (P_PlayerThink), then `RUN_THINKERS` dispatches
  every thinker with something to do in that order, each thing's movement, fall and state
  countdown together (P_MobjThinker); what one makes runs the same tic, after. A state set on
  a thing whose turn is still to come, or a thing spawned, counts down this tic too
  (`THINK_AHEAD`). The player's body and its pickups moved out of P_PlayerThink into its own
  turn.
- **The oracle:** `dump.c` writes every thinker too, in the list's order, at chosen leveltimes
  (`ORACLE_MOBJS`); `npm run lmp-fixtures` keeps that for the idle demo and a new one that fires
  a shot (`NAME.mobjs`), and `npm run test:lmp` checks the port's thinkers against it one by one.
- **Where it stands:** on the idle E1M1 demo every column agrees for all 350 tics, and every
  thinker, in the same order, with the same position, angle, health, state and tics, at each
  tic dumped; on the shot demo too, but the puff's position (hitscan, L5). The MAP01 attract
  demo keeps the count of mobjs to tic 279 (was 52) and their states to 269 (was 40). Left: a
  state made due by another thinker after its turn goes on a tic late (the next pass picks it
  up); a sector's light or mover has no place relative to the things made in the same tic
  before it beyond its key; the monsters' sight and movement (L4).

**Phase L4: the monsters' movement and sight.** *Done.*
- **Sight:** P_CheckSight in 16.16 (`SIGHT_FX`): REJECT, then P_CrossBSPNode / P_CrossSubsector
  with P_DivlineSide (its slip included) and P_InterceptVector2, from the looker's eyes to any
  part of the target. P_LookForPlayers from `THINGS.LASTLOOK` (P_SpawnMobj's draw, kept), with
  its two rounds and its stop – alone, a monster whose lastlook is 1 skips its first look – and
  the field of view by R_PointToAngle2 and P_AproxDistance.
- **A_Chase:** the 45° turn on BAMs, with the sign of a 32-bit difference (a new mobj's movedir
  is 0, east, so from 180° it turns on round); P_CheckMeleeRange and P_CheckMissileRange on
  P_AproxDistance in 16.16; A_FaceTarget by R_PointToAngle2 and P_SubRandom() << 21.
- **The walk:** P_Move, P_TryWalk and P_NewChaseDir in 16.16 (`P_MOVE_FX`, `TRY_WALK`,
  `NEW_CHASE_DIR_FX`), stepping through `TRY_MOVE_MOBJ`, P_TryMove for monsters on the player's
  `CHECK_POSITION_FX` (ML_BLOCKMONSTERS added): steps, drop-offs, fliers' floatok, the spechit
  lines crossed (teleporters from the front, doors 4, lifts 10 and 88) and, blocked, used
  (P_UseSpecialLine: door 1 opens, a locked one answers).
- **The cost:** sight through the BSP costs about 0.7 ms a check against the blockmap walk's
  0.3 (the answer within one look is kept); a tic with monsters about is some 1.5 ms dearer.
- **Where it stands:** a new fixture, e1m1-wake (the player walks into the zombiemen's view and
  stands while they wake and chase), agrees with vanilla in every column for all 230 tics, and
  thinker by thinker at each tic dumped. The walk keeps every column to the pistol's first
  puff (105); MAP01's attract demo keeps the player 572 tics (was 512), the random index to
  609 (was 237) and the mobjs to 647 (was 279). What's left starts at the shots (L5). The lost
  soul's charge still moves in doubles (L5, with PIT_CheckThing's slam).

**Phase L5: attacks.** *Done.* Test: the attract demos stay in step through the fighting.
- **The shots (done):** P_PathTraverse in 16.16 (`PATH_INTERCEPTS`: the blocks as DOOM steps
  through them, each block's lines in BLOCKMAP order, then its shootable things, those whose
  middle is in it and whose corner-to-corner diagonal the trace crosses), P_AimLineAttack
  (`AIM_LINE_ATTACK`: the slopes narrowed by each opening, the first thing met within them) and
  P_LineAttack (`LINE_ATTACK`: the shootable special lines, the wall puff 4 units short and none
  into a sky, a thing's blood – a barrel's puff – 10 short, then the damage). P_BulletSlope,
  P_GunShot, the shotguns, the chaingun, A_Punch and A_Saw (its lunge) and the monsters' bullets
  on them, each P_SubRandom drawn as DOOM draws it (`BIN_AND` evaluates its argument twice: a
  draw inside one drew twice).
- **The damage (done):** P_DamageMobj in order: a charging lost soul stopped, half on the
  easiest skill, the thrust – damage × 12.5 / mass along R_PointToAngle2 from what hit (the
  shooter, the missile), C's 32-bit wrap included, none from the chainsaw, a blow under 40 that
  kills from more than 64 below throwing it forwards (P_Random() & 1) – E1M8's floor that never
  kills, armour, the pain roll, reactiontime, and the retarget under the threshold (the player's
  and a barrel's never counting down). P_KillMobj: the corpse a quarter as tall, sliding on as
  thrown; a world's kill of a player counts against them. P_XYMovement for monsters, corpses
  and barrels (`XY_MOVEMENT_MOBJ`: halved steps, friction and STOPSPEED, none in the air, a
  corpse half off a step sliding on); a thing set moving before its turn moves in its turn
  (`LATE_MOVERS`, `RUN_LATE`), as DOOM runs every mobj every tic. P_DeathThink's turn to the
  killer in BAMs. Puffs and blood are info.c's 16 tall under their own sector's ceiling. The
  test harness restarts the level when the dead player presses use (G_DoReborn).
- **The missiles (done):** P_SpawnMissile (`SPAWN_MISSILE_FX`: R_PointToAngle2 to the target,
  a shadow's P_SubRandom() << 20 after the spawn's draw, FixedMul(speed, finecosine), momz over
  P_AproxDistance / speed tics; the mancubus's spreads and the revenant's 16 up through it),
  P_SpawnPlayerMissile (`FIRE_MISSILE`: P_AimLineAttack's three tries), P_CheckMissileSpawn
  (`>> 1` on), and the flight (`MISSILE_STEP`: MAXMOVE, the halved steps; `TRY_MOVE_MISSILE`:
  PIT_CheckThing in P_CheckPosition's block order – overhead, underneath, the shooter, its
  species, a solid thing that can't be hurt – then the lines with only one-sided ones blocking,
  the gap, the ceiling and the 24-unit step; the line that lowered the ceiling, `CEILINGLINE`,
  for the sky hack; P_ZMovement on the floorz and ceilingz its last move found). P_SpawnMobj's
  floor and ceiling for a missile; the monsters' lines crossed by the missiles that may.
- **The lost soul and the pain elemental (done):** A_SkullAttack in 16.16, the charge through
  `XY_MOVEMENT_MOBJ`: PIT_CheckThing's slam (`SKULL_CONTACT`: the first solid, shootable or
  pickup thing its box meets, no heights asked, and the damage roll whether it can be hurt or
  not), a wall stopping it, its spawn state the tic after; the floor bounce only from The
  Ultimate DOOM's exe on (DOOM II's v1.9 zeroes momz first: Chocolate's
  correct_lost_soul_bounce). A_PainShootSkull: more than 20 lost souls (dying ones too), the
  prestep in 16.16, P_TryMove or the new soul killed at once.
- **The blasts (done):** P_RadiusAttack over the blockmap in its order (rows, then columns),
  the box distance less the radius in whole units, P_CheckSight from the victim to the bomb,
  thrown back from the bomb; the Cyberdemon and the Spider Mastermind immune. A_BFGSpray's 40
  rays by P_AimLineAttack from the player, each MT_EXTRABFG spawned before its 15 rolls.
- **And with them:** PIT_CheckThing's pickups – the player touches specials at each spot a move
  tries, not where the tic ends; standing still, nothing (`TOUCH_SPECIALS` from
  `CHECK_POSITION_FX`). A thing's floorz and ceilingz are P_TryMove's (`TRY_MOVE_MOBJ` keeps
  them; a moving sector makes the rest look again), and P_ZMovement lifts one below its floor at
  once (a thrown monster up a step). P_SpawnMapThing's ANG45 × (angle / 45) for every thing.
  P_CheckMeleeRange in 16.16. The body's health (mo->health) follows the player's on pickups.
- **Where it stands:** new fixtures from the title loop's other demos (E1M2, E1M3, MAP02–04) and
  a barrel shot on E1M2. All but E1M3's agree with vanilla in every column to the end (700 tics
  each; the barrel's 161; E1M2's through a death and the restart); `npm run test:lmp` asserts
  it. E1M3's parts at tic 442: a door closing on the player (P_ChangeSector's fit test, the
  door's reversal) shuts a zombieman's view a tic sooner than vanilla's – the movers, L6. Left
  within a block: things met newest first, where DOOM's blocklinks put the one that last moved
  first.

**Phase L6: the world.** *Done.*
- **The planes:** T_MovePlane (`MOVE_PLANE`): a step of the speed, past the destination it
  stops there, and P_ChangeSector after every step (`CHANGE_SECTOR`): every thing in the
  sector's block box (P_GroupLines' blockbox, MAXRADIUS wider: `SECTORS.BB_*`), in the blocks'
  order, looks again at its floor and ceiling (P_ThingHeightClip, `THING_HEIGHT_CLIP`, through
  `CHECK_POSITION_FX`: a player touches the pickups there); one on its floor rides it. One
  that no longer fits: a corpse is crunched to gibs, a dropped item is gone, a shootable
  thing makes the plane go back – or, crushing, every fourth tic takes 10 and bleeds (MT_BLOOD
  thrown P_SubRandom() << 12 each way). A door closing on someone in the next sector goes
  back up.
- **The thinkers:** T_VerticalDoor, T_PlatRaise, T_MoveFloor and T_MoveCeiling (`MOVER_STEP`)
  by DOOM's own types (`MOVERS.MTYPE`: vldoor_e, plattype_e, floor_e, ceiling_e; an old save's
  are worked out, `MOVER_TYPE`), and their set-up as EV_DoDoor, EV_VerticalDoor, EV_DoPlat,
  EV_DoFloor, EV_DoCeiling, EV_BuildStairs and EV_DoDonut set them up: VDOORSPEED and the blazing
  ×4, a close door that doesn't go back up, PLATSPEED's halves and quadruples, the perpetual
  lift's random start, lowerFloor from −500, raiseToHighest from 0, raiseFloorCrush 8 short of
  the lowest ceiling around, raiseFloor24AndChange (59, 93) a floor, lowerAndCrush that doesn't
  crush, the crushers' slow eighth while they crush, the stairs' FLOORSPEED / 4 and the height
  counted past a step already moving; the sounds as theirs.
- **Things' floors:** every thing keeps its floorz and ceilingz (P_SpawnMobj's, its subsector's;
  P_TryMove's; P_ChangeSector's), and P_ZMovement goes by them – a puff or blood, out of the
  blockmap, keeps the ones it was born with; a flier at rest on its floor stays there. A
  teleport lands on the sector's own floor (P_TeleportMove).
- **The blocks' order:** DOOM's blocklinks put the thing last linked – spawned or moved – first
  in its block (`THINGS.LINK_SEQ`, a trigger on x and y), and every block walk goes by it:
  P_CheckPosition (which now meets things in order: a pickup touched until a solid thing stops
  the move), P_PathTraverse, the blasts, the lost soul, the missiles.
- **And:** mobjinfo's radius and height for every type (`gen-states` now writes them: the
  decorations are 16 tall, not 48); P_PlayerInSpecialSector only on the floor, the suit's
  P_Random() drawn every tic on the worst floors; P_DeathThink's restart on any use; a dead
  player's body, a corpse, sliding off a step; the weapon keys as P_PlayerThink picks them (the
  fist's gives the chainsaw unless it's in hand and you're berserk).
- **The oracle:** `dump.c` writes each sector whose floor, ceiling, light or special changed
  (`ORACLE_SECTORS`), for setting the port's beside it. `npm run lmp-fixtures` makes ten more
  fixtures: the attract demos' scripted player walking E1M1–E1M5 and MAP01–MAP05 for 2100 tics
  each (`fromBot`).
- **Where it stands:** every fixture – the scripted ones, the seven title demos', the ten bot
  walks (through doors, lifts, crushers, deaths and restarts) – agrees with vanilla in every
  column to its end; `npm run test:lmp` asserts it.
- **Through the level's end:** `playAgainst` goes on past an exit. The intermission runs a tic
  for each of the demo's (`IntermissionState`, as G_Ticker's GS_INTERMISSION calls WI_Ticker;
  the trace has no lines there). Fire or use pressed hurries it on (WI_checkForAccelerate, with
  attackdown and usedown carried over from the level). Then G_DoWorldDone loads the next map
  (`nextDemoMap`: the player kept, P_Random's index going on), its P_SetupLevel line set
  against the trace's. DOOM I's E?M8 and DOOM II's finale maps end the demo there. Freedoom's
  exits all lie behind keys and switches, so `e1m1-exit` and `map01-exit` play on a PWAD of
  the map with one line the walk crosses made a W1 exit (`EXIT_PWADS`, `exitPwad`: only the
  special changes, so the nodes hold; the oracle gets it with `-file`). Both keep step through
  the screen into E1M2 and MAP02, every line of vanilla's trace (`unplayed`: none left over).
- **The switches' buttons:** P_ChangeSwitchTexture (`CHANGE_SWITCH_TEXTURE`) flips one part,
  top, then middle, then bottom, shot switches too. A repeatable one starts a button
  (P_StartButton, `BUTTONS`) that P_UpdateSpecials (`BUTTONS_TICK`, after the thinkers) turns
  back after BUTTONTIME, 35 tics. Always DSSWTCHN (vanilla's exit switch has lost its special
  before the DSSWTCHX test). Not saved, as vanilla's aren't.

**Phase L7: playing them.** *Done.*
- **The player:** `LmpPlayer` (`src/lmp.js`) answers the page's demo turns (`take`) from a
  `.lmp`'s ticcmds, one a tic whatever the game shows, as G_Ticker reads them: a level's
  (DOOM_TIC's arguments), an intermission's (WI_checkForAccelerate's press, fire and use apart,
  attackdown and usedown carried over from the level and back into the next), a text screen's,
  and the next level or the restart, which the game names (no seed: P_Random goes on). It
  refuses a netgame's demo (`lmpProblem`).
- **On the page:** **Load…** takes a `.lmp`; `?playdemo=` and `?timedemo=` play a WAD's `DEMOn`
  lump; the title loop plays a WAD's `DEMO1`–`DEMO4` where it has them (D_DoAdvanceDemo; Freedoom
  has none, so its loop keeps the port's recordings), and a demo there stays in the loop through
  its next levels. At the end, G_CheckDemoStatus: the title loop (`doom.demo.lmpEnd` keeps where
  the game stood, for tests). The next level and a restart keep the game's skill (gameskill), not
  the setting's: a demo at another skill went on at the wrong one before.
- **Tests:** the browser test gives the page a PWAD with E1M1's exit line and the `e1m1-exit`
  fixture as its `DEMO1`: the title loop plays it through the intermission into E1M2 and ends
  where vanilla's trace ends (tic, P_Random's index, the player's x, y, z, angle and health),
  then goes on to CREDIT; `e1m2-barrel.lmp` through Load… the same. `test:lmp` checks
  LmpPlayer's turns, and with `WAD=` (and `PWAD=`) plays each of the WAD's `DEMOn` against the
  oracle's trace of it, made there. Checked here on Freedoom with a PWAD of three fixtures as
  `DEMO1`–`DEMO3`; id's own demos wait for someone with the WADs.

**Phase L8: netgames.** *Done.*
- **The fixtures:** `scriptedNet` writes two or three players' ticcmds a tic: `e1m1-coop` and
  `map01-coop`, `e1m1-dm` (deathmatch), and `e1m1-altdeath`, three players' seeded wanders
  (`wander`) in `-altdeath` for 1,070 tics, through deaths and respawns. Chocolate Doom plays a
  demo with a second player as a netgame; its trace follows consoleplayer.
- **The harness:** `playAgainst` writes every player's ticcmd (`TICCMD`) and runs `NET_TIC`;
  `portRow` reads consoleplayer. `lmp-rnglog` does netgames too.
- **What it found:**
  - `INIT_MAP` dropped everything but items in deathmatch: `NOT (dm > 0 AND pickup = 'key')` is
    NULL for a thing with no pickup. Monsters, barrels and decorations are back.
  - P_GiveWeapon's staying weapon: an owned one does nothing at all (it gave its ammo every
    touch); a new one five clips in deathmatch, two in co-op, BONUSADD.
  - G_DoReborn: P_DeathThink only makes the player PST_REBORN (`DEAD` 2); NET_TIC brings them
    back first thing the next tic, the corpse detached, each spot tried with G_CheckSpot's
    P_CheckPosition of the corpse (`CHECK_SPOT`), co-op through every player's start in turn;
    the teleport fog before the player, where the DOS build put it (Chocolate Doom's
    finetangent[] emulation for starts facing west to south-east, with the 32-bit wrap).
  - A sector's soundtarget and a monster's target are the player's old body after a respawn (a
    corpse: not shootable); the port named the player, so A_Look and A_Chase found the new
    body at once. They're given the old body now.
  - `leveltime` in a tic is one less than the port's `TIC` (P_Ticker counts it up after the
    thinkers): the damaging floors (`leveltime & 31`), P_ChangeSector's crush (`& 3`), the
    planes' sounds (`& 7`), Nightmare's respawn roll and A_Tracer (`gametic & 3`) were all a
    tic early.
- **On the page:** `LmpPlayer` gives a netgame's tics as `NET_TIC` rows; the page loads the map
  for its players and mode and looks through its consoleplayer (`demoNet`). The browser test
  plays `e1m1-altdeath.lmp` through Load… to where vanilla's trace ends.

**Phase L9: netgames through a level's end.** *Done.*
- **The fixtures:** `e1m1-coop-exit` (player 1 over E1M1's line 834, made an exit; player 2
  presses the screen on), `e1m1-dm-exit` (player 2, the one not watched, over line 722),
  `map01-coop-exit` (DOOM II: the stats, then "entering"), and `e1m1-altdeath-exit`, the three
  wanderers 350 tics longer with line 582 an exit (crossed at tic 873, player 1 down to 12).
- **The harness:** at a netgame's exit `playAgainst` builds `NetgameState` or `DeathmatchState`
  from every player's kills, items, secrets and frags, each tic any player's new press hurries it
  (WI_checkForAccelerate, every player's attackdown and usedown), and every player's are set at
  the next map. The screens' code matched vanilla's already.
- **What they found:** P_SpawnPlayer gives the body the player's health (`mobj->health =
  p->health`); INIT_MAP gave every body 100 (wrong for the wounded, and for a DeHackEd Initial
  Health). G_DoLoadLevel makes a player dead at the exit PST_REBORN: G_PlayerReborn's new start
  there (INIT_MAP only cleared `DEAD`). `netgame-test` checks both.
- **On the page:** `LmpPlayer` gives a netgame's intermission tics (anyone's press) and carries
  every player's buttons into the next map; the page's netgame and deathmatch screens take
  their stats from the demo's players. The browser test plays `e1m1-coop-exit.lmp` through the
  netgame screen into E1M2 to where vanilla's trace ends.
- **Left, noted:** vanilla's `dofrags` is a static never reset, so after a game with frags every
  later netgame screen counts frags too; the port's starts over each screen. And its deathmatch
  screen counts the totals up with the cells, where vanilla shows the final totals at once.


- ~~**Armour types.**~~ Done: green armour (type 1) absorbs ⅓, and blue armour, the megasphere
  and IDKFA (type 2) absorb ½. Bonuses keep the type, and used-up armour loses it.
- ~~**Weapon raise and lower.**~~ Done: `pendingweapon`, `A_Lower` and `A_Raise` at 6 units a tic
  (31 tics from one weapon to the next), `P_CheckAmmo` switching instead of firing, pickups and
  berserk bringing their weapon up, the weapon rising at each level start and dropping at death.
- ~~**Monster active sounds.**~~ Done: `A_Chase`'s `activesound` (`THING_TYPES.ACTIVE_SND`), 3 in
  256 per chase step that doesn't attack.
- ~~**Monster chase details.**~~ Done: `P_NewChaseDir`/`P_TryWalk`/`P_Move` with eight headings,
  `movecount` and turnaround avoidance, the 45° turn, `MF_JUSTATTACKED`, the `movecount` gate on
  missile attacks, `A_Look`'s 180° field of view, monsters opening doors they bump into
  (`P_Move`'s special lines), and fliers rising and sinking when only the height blocks them
  (`MF_FLOAT`, `MF_INFLOAT`), and `P_CheckSight`'s `REJECT` test before every monster's sight
  line (so `A_Look` sees as far as vanilla's).
- ~~**Sector specials.**~~ Done: 10 and 14's timed doors, 11's exit at 10 health, and type 4's
  strobe (it was only hurting). Every type `P_SpawnSpecials` knows is handled now.
- ~~**Linedef specials.**~~ Done: every special the player can trigger, the scrolling wall (48)
  included (see the README's list).
- ~~**Monsters crossing lines.**~~ Done: teleporters 39/97/125/126, door 4 and lifts 10/88 as they
  walk over, door 1 as they bump into it. A charging lost soul doesn't trigger lines (its flight
  isn't a `P_Move`).
- ~~**Telefrag.**~~ Done: the player's teleport kills what stands on the destination; monsters are
  blocked by it (except on MAP30). Teleports also leave fog at both ends and freeze the player
  for 18 tics.
- ~~**Multiplayer.**~~ Done ([src/net.js](../src/net.js), `NET_TIC`): co-op and deathmatch for
  up to four players, peer to peer over WebRTC with copy-paste invite codes, in lockstep with a
  checksum every 35 tics. The other players are animated (`S_PLAY…`) and coloured
  (`R_InitTranslationTables`); deathmatch has its starts, frags, `-altdeath`'s respawning items,
  `-timer`, the status bar's frag count and the frag matrix at the intermission; co-op the per-player
  intermission. The relay ([worker/relay.js](../worker/relay.js), a Cloudflare Worker): six-letter
  room codes instead of pasted replies, and TURN servers with short-lived credentials for players
  behind strict NATs; tested locally (`npm run test:relay`, and the co-op test through
  `scripts/relay-dev.mjs`), deployed once someone has the Cloudflare account.
- ~~**DEHACKED beyond `[STRINGS]`.**~~ Done ([src/dehacked.js](../src/dehacked.js)): Thing, Ammo,
  Misc, Cheat and BEX [PARS]; Frame, Pointer and Weapon with the frame tables (phase 5). Sound and
  Text blocks aren't supported. Loading a `.deh` file comes with PWADs (the loader already
  takes the text: `loadResources(db, wad, { dehacked })`).
- ~~**PWADs.**~~ Done: PWADs on top of the main WAD (`-file`, with flats and sprites merged as
  `-merge` does), and a `.deh` patch (`-deh`). They're remembered across reloads too (IndexedDB, with
  their main WAD).
- ~~**Netgame launch options.**~~ Done: `-nomonsters`, `-respawn` and `-fast` as three checkboxes
  in the panel, sent in the start message like the game type and timer, kept in `GAME` for
  `INIT_MAP` (no monsters), `WORLD_TIC` (the respawns) and `SET_STATE` (the Nightmare
  speed, which `-fast` now shares) to read.

## Rendering

- **Performance.** The plan was measurement first (the machine is noisy, so alternate runs):
  (a) count what `FRAME_WALLS` sends per row and derive what can be derived on the JS side;
  (b) reuse the previous frame's visible set when the view hasn't moved; (c) a binary result
  transfer in `firebird-wasm`. Measure with `node scripts/frame-bench.mjs E1M1 E1M2 …` (every
  monster awake, eight spots per map looking four ways, the fastest of three).
  - ~~(a)~~ Done: `FRAME_WALLS` sends 5 values a slice, not 14. The opening, the clip window and
    the visplane rows are worked out again in `renderer.js` (`expandWalls`, `visplaneMarks`),
    exactly: the smoke test compares them with `RENDER_WALLS`, and every map of both WADs (1,020
    views, 964,338 slices) agreed. Interleaved, E1M1–E1M3 and E2M2: 25.6 → 21.6 ms.
  - ~~(b)~~ Done, exactly: while the view and the sectors' heights are unchanged, the page draws
    the last answer again (0 ms standing still). Reusing it when the view has moved only a little
    would draw something Firebird didn't decide, so it isn't done.
  - ~~(c)~~ Measured and not worth doing. Timed inside `firebird-wasm` 0.4.1 (E1M1–E1M3 and
    E2M2, 32 views): of `FRAME_WALLS`' ~20 ms, the browser's side – copying the JSON out of the
    heap and parsing it – is ~0.5 ms; the rest is the engine. Returning rows at all costs ~1.3 µs
    a row whatever they hold (three integer columns: +1.5 ms over a bare `COUNT(*)`), and
    doubles cost no more than integers (two double columns +2.1 ms, the same cast to integers
    +2.2 ms), so formatting them isn't the cost either. A binary result encoding would remove
    the formatting and parsing, ~0.5–1 ms of the 20, and keep the per-row fetch. That agrees
    with `firebird-wasm`'s own plan (`docs/plans/typed-results.md` in `mariuz/electric-firebird`),
    which argues against replacing its JSON results. The page is on 0.7.0 and its build without
    threads (`firebird-embedded-st`), which measured faster than the threaded one: a tic
    15.4–15.9 ms against 17.9–18.1, `FRAME_WALLS` 23 against 25–28, a map load ~520 ms against
    ~715, the engine started in 1.3 s against 2.6, and no cross-origin isolation. It uses the binary
    parameters and `execBatch` (0.4) for loads and saves. Two later options measured within the
    noise here and are left off: 0.5.0's prepared-statement cache, and 0.6.0's `sharedReads`
    (autocommit reads in one shared read-only transaction; it played a 300-tic game to the same
    checksum, and a frame's cost is executing, not starting transactions). The page is on
    0.14.0 now, whose results come back binary (0.13's `FBR\x01` buffer, and 0.14 hands it
    from the Worker to the page without a copy). In the page that did more than the estimate
    above: turning on the spot in E1M1, alternately against 0.7.0, `FRAME_WALLS` 22.6 against
    26.4 ms, `DOOM_TIC` 16.2 against 17.2, 22.1 frames a second against 20.3 (the Worker's
    `postMessage` of a JSON string and its parse were the bigger part). Under Node, with no
    Worker, it saves ~0.6 ms on 1,100 rows and the frame bench can't see it.
  - ~~(d)~~ Done: timed stage by stage (E1M1–E1M3 and E2M2), a frame's walls were the BSP walk
    and projection 9.1 ms, the sort 0.5, `RENDER_WALLS`' loop 6.8 and handing the rows over 1.8.
    Most of that loop was the visplane rows it worked out for every slice. `FRAME_WALLS` never
    sends them, and the browser works them out again. `RENDER_WALLS_SEEN` clips the same and
    nothing more: 18.8 → 14.5 ms, and 12.4 → 9.5 on MAP01–MAP04, alternate runs, the same slices
    (the smoke test holds it to `RENDER_WALLS`).
  What's left is the work itself: the BSP walk and column projection ~9 ms, and the sort and clip
  ~2 ms. Tried after it and not kept, in the BSP walk's column loop: a seg's fixed opening set
  once rather than every column, about 4% and within the noise; and jumping to the next
  uncovered column with `POSITION`'s start position, 5% slower than testing each. `DOOM_TIC` was halved by keying the BLOCKMAP by cell (10 ms
  on average over E1M1–E1M3 and E2M2, from 22). Tried and measured no better: shaving statements
  off the per-column loop (the cost is per row, not per statement), folding the clipping into the
  BSP pass with per-column clip strings (`OVERLAY`/`SUBSTRING` cost more than the layer they
  save: 27 ms), `FOR SELECT` instead of the cursor, sending the clip values as whole rows. Ideas
  left: caching static per-map work. Moving the per-column stepping to JS (about 3× faster
  walls) was considered and turned down: Firebird decides, JavaScript draws.
- ~~**Automap.**~~ Done: zoom (= -), the whole-level view (0), follow mode and panning (F, arrows),
  the grid (G) and marks (M, C), as `AM_Responder` and `AM_Ticker` have them.
- ~~**The automap in netgames.**~~ Done: `AM_drawPlayers` (`automapPlayers` in `automap.js`):
  in co-op every player's arrow in their colour (green, grey, brown, red), near black while
  invisible; in deathmatch only your own, and no IDDT there (`AM_Responder`).
- ~~**Gamma correction.**~~ Done: `v_video.c`'s `gammatable` in `present.js`, over the
  presenter's palettes; F11 steps the level with its message, and the setting is remembered.
- ~~**Light diminishing and colormaps.**~~ Done: the exact `scalelight`/`zlight` tables and
  lookups, low detail's quirk, and the muzzle flash's `extralight`, checked against DOOM's fixed-point
  arithmetic by `npm run test:light`.
- ~~**Status bar.**~~ Done, frags in deathmatch included. The face is done:
  `ST_updateFaceWidget`'s priorities, turn faces and pain levels, plus `P_DeathThink`'s death camera.
- ~~**Messages.**~~ Done: each pickup shows the WAD's `DEHACKED` string (`GOTARMOR`,
  `GOTSHOTGUN`, …: Freedoom has them all, and a PWAD or `.deh` can replace them), else plain words
  of our own.

## Screens

- **Doom I episode maps with id's WADs.** The intermission's splats, "you are here" pointer and
  animations are drawn and checked pixel by pixel through the real renderer (`intermission-test`),
  with Freedoom's 1×1 placeholders lent a picture of its own. `intermission-test` and
  `finale-test` take `WAD=` (`scripts/wad-arg.mjs`): pointed at id's `doom.wad` they check
  that every episode-map picture is real and drawn where it belongs, and that each episode's end
  goes straight to its art. With `doom2.wad` they check the cast call and the borrowed text.
  What's left is for someone with the WADs to run it.
- ~~**Netgame chat.**~~ Done: `hu_stuff.c`'s T to everyone, G/I/B/R to one player (with three
  or more), Alt+0–9 the macros (our own defaults, a DEHACKED's `HUSTR_CHATMACRO`s over them), the
  sender named by the DEHACKED's `player_names[]`. The text goes a character a tic in the ticcmd's
  `chatchar`, as DOOM sent it (`src/chat.js`).
- ~~**Screen wipe.**~~ Done ([src/wipe.js](../src/wipe.js)): the column melt between the title,
  the game, the intermission and the endings, and on every level load.
- **Doom I endings' text with id's WADs.** They go straight to the art. They could borrow Freedoom
  Phase 1's `E1TEXT`–`E4TEXT` the way Doom II's screens borrow Phase 2's, if that's wanted.

## Audio

- ~~**Sound.**~~ Done ([src/channels.js](../src/channels.js)): 8 channels with `sounds.c`'s
  priorities, `P_AproxDistance` attenuation, map 8's floor, sounds that follow their source and
  stop with it. Not done: the chainsaw's and others' random pitch (vanilla 1.9 doesn't do it
  either).
- ~~**Music.**~~ Done: an emulated YM3812 (`src/opl.js`) driven by DMX's logic (`src/dmx.js`), in an
  AudioWorklet; and the YMF262 (OPL3) in stereo with 18 voices as DMX's `-opl3` option drove it,
  the **Synth** setting. Not done: the rhythm mode, the timers and 4-operator channels (DMX uses
  none of them).

## Tooling

- ~~**A visual regression test.**~~ Done (`npm run test:visual`, in CI): the README's thirteen
  pictures are rendered again and compared pixel for pixel with `docs/screenshots.json`. The
  simulation's `p_random()` makes them come out the same every time. The title loop's demos have
  the same guard (`npm run test:attract`): each replays to the checksum stored in it.
- ~~**Save compatibility.**~~ Done: `scripts/fixtures/saves/` holds a save in every shape the
  game has written (twelve, one per distinct set of tables and columns since the first save),
  made by `npm run save-fixtures` from git worktrees of each schema commit. `savegame-test`
  loads each with today's code: every saved value back, and 35 tics played on. None needed
  migrating; newer columns take their defaults.
- ~~**Four players over the network.**~~ Done: `npm run test:coop` ends with four pages, the host
  relaying for three guests: each one's keys move only their player, the four checksums agree
  while all fire, a chat to one player reaches only them, and a guest leaving stops the rest.
  It found the host keeping a guest's desync to itself (the others froze); `Lockstep.receive`
  now passes it on, and `netgame-test` checks that with four peers in a star.
- ~~**Touch controls.**~~ Done (`src/touch.js`): a move pad where the thumb lands (running past 1.5
  radii), the right half turning, FIRE held, USE, WPN (the next slot's number key), MAP and the menu;
  arrows, OK and back in the menus; a tap a key on the title and the endings. Checked in Chromium's
  phone emulation; a real phone is still for the Safari and iPhone pass.
- ~~**An installable app.**~~ Done: `public/manifest.webmanifest` (standalone, the page's colours)
  and icons made at build time from Freedoom's status bar face (`scripts/icons.mjs`: 192, 512, a
  maskable 512, the apple-touch-icon and a favicon), all in the offline shell.
- ~~**Offline play.**~~ Done ([public/sw.js](../public/sw.js)): the page's files are stored whole
  at install under a version the build stamps in, the WADs as the page downloads them
  (`keepWad`); network first, the caches when there's none. `openDatabase` now unregisters only
  the old `coi-serviceworker.js`. The browser test plays a level with the server stopped (Playwright's
  `setOffline` doesn't reach a service worker's own fetches, so stopping the server is the test).
- ~~**A faster test suite.**~~ Done (`npm run test:all`, `scripts/test-all.mjs`): the 28 tests run
  as many at once as there are cores, the longest first, after one build that the two browser
  tests serve (`NO_BUILD=1`). About 9 minutes here against 25 one after another. CI runs it in
  three jobs side by side (`--part=sql|browser|coop`): in one job on a 4-core runner the browser
  tests took 12–16 minutes beside the rest, longer than the old steps one at a time. The
  browser tests were the critical path, until the `.lmp` demos grew past them: alone they took 9
  of the SQL job's 13½ minutes, starting last. Now they're four shares of their own
  (`LMP_SHARD=i/n`, balanced by the demos' length) in a fourth job (`--part=lmp`), side by side,
  so no job runs much past the browser test's four minutes.
- ~~**A browser matrix.**~~ Done (`.github/workflows/browsers.yml`, `scripts/launch-browser.mjs`):
  the browser and co-op tests run in Firefox and WebKit as well as Chromium, all passing; the
  README's **Browsers** lists what that covers. It found WebKit throwing on a send over a
  closing data channel (now the link closes). Left: Safari itself, pointer lock and touch, by hand.
- ~~**A test for the live frame loop.**~~ Done (`npm run test:browser`, in CI): headless
  Chromium plays through the title, the menus, a level, quicksave and quickload, the
  intermission, the next level, an ending, End Game and an attract demo; `npm run test:coop`
  connects two pages over WebRTC and plays co-op and deathmatch in lockstep.
