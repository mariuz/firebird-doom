// net.js – co-op over the network, the way DOOM played it: lockstep.
//
// Nothing about the game crosses the wire but each player's ticcmd, once a
// tic: [fwd, side, turn, fire, use, weapon, run, chatchar, special] (a chat
// character for hu_stuff.c's chat.js; BT_SPECIAL's pause or save). Every peer runs the same
// simulation (Firebird's NET_TIC) on the same commands from the same start,
// and the same game unfolds on every screen – what d_net.c did over IPX.
//
// Lockstep: the host (player 1) gathers every player's command for tic T and
// sends the full set to everyone; each peer runs tic T once it has it. A peer
// submits its own commands a few tics ahead (the input delay), so the host has
// them in time. Every 35 tics each peer reports a checksum of its game, and the
// host compares them: any difference is a desync, and the game stops.
//
// A guest who goes (says 'bye', or whose link closes) drops out, as D_QuitNetGame drops a node:
// from the next tic the host sends out, their command is null – out of the game – and the
// others play on. The host can let them back in: it holds its tics, saves the game as it
// stands after the last it sent, and the returning player starts from that save at that
// tic; their commands are wanted again from the next (rejoin).
//
// The host going doesn't end it (not vanilla: DOOM's game ended with its arbitrator). The guests
// have links to each other too, made through the host as the game starts (the host passes each
// pair's invite and reply along, so nobody swaps more codes), and the lowest-numbered player still
// in the game takes over: it asks the others which tics they had, sends again whatever one of them
// missed, and goes on from the last tic any of them had (lost, below). Every peer keeps its last
// tics and its own commands for that. The old host is out of the game from then, and the new one
// can let them back in like any other.
//
// The connection: WebRTC data channels, peer to peer: the game's traffic a star through the
// host, with the guests' links to each other standing by for a takeover. With no server to introduce the players, they swap codes themselves
// (the host's invite, the guest's reply): an SDP offer and answer, sent once
// ICE gathering has finished, through a public STUN server. With a relay
// (worker/relay.js, a Cloudflare Worker: relayClient below) the host's invite
// waits there under a six-letter room code and the reply comes back the same
// way, and its TURN servers carry the game for players whose NATs won't let
// them reach each other directly.

export const NET_VERSION = 6;   // (2: the launch options and the chatchar; 3: the special; 4: a save in the start message; 5: drops and rejoins; 6: the host's place handed on)

/**
 * The ticcmd's ninth value, G_BuildTiccmd's BT_SPECIAL: 0 none, SPECIAL_PAUSE
 * (BTS_PAUSE), or SPECIAL_SAVE + slot (BTS_SAVEGAME, the slot in the bits above).
 */
export const SPECIAL_PAUSE = 1;
export const SPECIAL_SAVE = 2;
export const MAX_PLAYERS = 4;
const IDLE = [0, 0, 0, 0, 0, 0, 0];
/** how many tics back each peer keeps the tics it has had, and its own commands: enough for a takeover */
const KEEP = 64;

/** The lockstep protocol, transport aside: send(to, msg) delivers MSG to player TO (or 'all'). */
export class Lockstep {
  /**
   * @param me       this peer's player number
   * @param players  how many in the game
   * @param send     (to: number | 'all', msg) → void
   * @param delay    tics of input delay
   * @param ahead    how far past the last tic run a peer may submit
   * @param start    the tic play starts after (a player rejoining: the tic of the host's save)
   * @param host     the host's player number (1 at the start; another once the host has gone)
   */
  constructor({ me, players, send, delay = 3, ahead = 12, start = 0, host = 1 }) {
    this.me = me;
    this.players = players;
    this.send = send;
    this.delay = delay;
    this.ahead = ahead;
    this.hostId = host;
    this.host = me === host;
    this.submitted = start;      // the last tic this peer submitted a command for
    this.executed = start;       // the last tic taken by the game
    this.broadcast = start;      // (host) the last tic sent out complete
    this.out = new Set();        // the players out of the game (the host's word; a guest's from the newest tic it has)
    this.inTic = new Map();      // (host) tic → how many were in it (whose checksums count)
    this.hold = false;           // (host) no more tics out for now (a rejoin's save is being made)
    this.onDrop = () => {};      // (host) told of a player who has gone
    this.onHost = () => {};      // told of a new host: (old, now)
    this.reachable = () => [];   // the players this peer has a live link to (for a takeover)
    this.pending = new Map();    // (host) tic → array of commands so far
    this.ready = [];             // complete tics, in order: { tic, cmds }
    this.early = new Map();      // (guest) tic → commands, however they arrived
    this.got = new Map();        // every complete tic had lately, tic → commands (KEEP of them)
    this.mine = new Map();       // this peer's own commands lately, tic → command
    this.sums = new Map();       // (host) tic → { player: checksum }
    this.checkFrom = 0;          // (host) checksums of tics before this aren't compared (a takeover's)
    this.moving = null;          // (a new host) the takeover under way: who it waits for, what they had
    this.error = null;
    // the pipeline starts with DELAY tics of standing still
    for (let i = 0; i < delay; i++) this.submit(IDLE);
  }

  /** Room for another of this peer's commands? */
  canSubmit() { return !this.error && this.submitted - this.executed < this.ahead; }

  /** This peer's command for its next tic. */
  submit(cmd) {
    const tic = ++this.submitted;
    this.mine.set(tic, cmd);
    this.mine.delete(tic - KEEP);
    if (this.host) this.collect(this.me, tic, cmd);
    else this.send(this.hostId, { t: 'cmd', tic, cmd });
    return tic;
  }

  /** a complete tic, kept for a takeover */
  keep(tic, cmds) {
    this.got.set(tic, cmds);
    this.got.delete(tic - KEEP);
  }

  /** A message from player FROM. */
  receive(from, m) {
    if (this.error) return;
    if (m.t === 'cmd' && this.host) this.collect(from, m.tic, m.cmd);
    else if (m.t === 'bye' && from === this.hostId) this.lost(from);
    else if (m.t === 'bye' && this.host) this.drop(from);
    else if (m.t === 'tic' && !this.host && from === this.hostId) {
      if (m.tic > this.executed) this.early.set(m.tic, m.cmds);
      if (Array.isArray(m.cmds)) {
        this.keep(m.tic, m.cmds);
        // (who's out of the game, as the host's newest tic has it: a null command)
        this.out = new Set(m.cmds.map((c, i) => (c === null ? i + 1 : 0)).filter(Boolean));
      }
    } else if (m.t === 'sum' && this.host) this.checksum(from, m.tic, m.sum);
    else if (m.t === 'host' && from !== this.hostId) {
      // a new host says so before this peer has seen the old one go: gone, then (a host itself
      // hearing another: two took over, and that can't go on)
      if (!this.host) this.lost(this.hostId);
      if (this.hostId !== from && !this.error) this.fail(`player ${from} and player ${this.hostId} both took over as host`);
    } else if (m.t === 'takeover' && this.moving?.waiting.has(from)) this.reported(from, m);
    else if (m.t === 'desync') {
      // (host) a guest's reason for stopping goes on to the others: the host is the
      // only link they have, so without it three or four players would just freeze.
      // Not back to the one who said it: its channel may be on its way down, and
      // WebKit reports a send on that as a page error, whatever catches it
      if (this.host) for (let p = 1; p <= this.players; p++) if (p !== from && p !== this.me) this.send(p, { t: 'desync', why: m.why });
      this.fail(m.why);
    }
  }

  /** (host) a command in; any tic now complete goes out, in order */
  collect(from, tic, cmd) {
    if (tic <= this.broadcast || this.out.has(from)) return;
    let row = this.pending.get(tic);
    // (undefined: still to come; null: that player is out of the game)
    if (!row) { row = Array.from({ length: this.players }, (_, i) => (this.out.has(i + 1) ? null : undefined)); this.pending.set(tic, row); }
    row[from - 1] = cmd;
    this.flush();
  }

  /** (host) every complete tic out, in order – unless held, or a takeover is still gathering */
  flush() {
    while (!this.hold && !this.moving) {
      const next = this.pending.get(this.broadcast + 1);
      if (!next || next.some((c) => c === undefined)) break;
      this.broadcast++;
      this.pending.delete(this.broadcast);
      this.inTic.set(this.broadcast, next.filter((c) => c !== null).length);
      this.send('all', { t: 'tic', tic: this.broadcast, cmds: next });
      this.ready.push({ tic: this.broadcast, cmds: next });
      this.keep(this.broadcast, next);
    }
  }

  /** (host) player P has gone: out of every tic not yet sent, and the game goes on without them */
  drop(p) {
    if (!this.host || p === this.me || this.out.has(p)) return;
    this.out.add(p);
    for (const row of this.pending.values()) if (row[p - 1] === undefined) row[p - 1] = null;
    this.onDrop(p);
    if (this.moving?.waiting.delete(p)) this.settle();
    else this.flush();
  }

  /** (host) player P is back, from the tic after the last sent (the one their save is of) */
  rejoin(p) {
    this.out.delete(p);
    for (const [tic, row] of this.pending) if (tic > this.broadcast) row[p - 1] = undefined;
    this.flush();
  }

  /**
   * The host GONE (its goodbye, its link closed, or a new host heard from): not vanilla's – in DOOM
   * the game ended with the arbitrator. The lowest-numbered player still in the game takes over,
   * the same choice on every peer; out of the game are those the last tic had out, and GONE.
   * The new host asks the others what they had (TAKEOVER), and goes on from the last tic any of them
   * had: whatever one of them missed, it sends again, and the commands everyone had made for the
   * tics after go into its own. A peer that can't reach the new host stops.
   */
  lost(gone) {
    if (gone !== this.hostId || gone === this.me || this.error) return;
    const out = new Set(this.out);
    out.add(gone);
    let next = 0;
    for (let p = 1; p <= this.players && !next; p++) if (!out.has(p)) next = p;
    const live = new Set(this.reachable());
    if (!next || (next !== this.me && !live.has(next))) { this.fail(next ? `the host left, and player ${next} can't be reached` : 'the host left'); return; }
    this.hostId = next;
    this.host = next === this.me;
    this.out = out;
    this.sums.clear();
    this.inTic.clear();
    this.onHost(gone, next);
    if (this.host) {
      // (the others still in it, each to say what they had; tics wait until they all have)
      const waiting = new Set([...live].filter((p) => p !== this.me && !out.has(p)));
      for (let p = 1; p <= this.players; p++) if (p !== this.me && !out.has(p) && !live.has(p)) out.add(p);
      this.moving = { waiting, upto: new Map(), theirs: [] };
      this.send('all', { t: 'host' });
      this.settle();
    } else {
      let upto = this.executed;
      while (this.got.has(upto + 1)) upto++;
      this.send(next, { t: 'takeover', upto, got: [...this.got], mine: [...this.mine].filter(([t]) => t > upto) });
    }
  }

  /** (a new host) player FROM's TAKEOVER: the tics they had, and their own commands past them */
  reported(from, m) {
    const num = (v) => (Number.isInteger(v) ? v : -1);
    for (const [t, cmds] of Array.isArray(m.got) ? m.got : []) if (num(t) > 0 && Array.isArray(cmds) && !this.got.has(t)) this.got.set(t, cmds);
    this.moving.upto.set(from, num(m.upto));
    for (const [t, c] of Array.isArray(m.mine) ? m.mine : []) if (num(t) > 0) this.moving.theirs.push([from, t, c]);
    this.moving.waiting.delete(from);
    this.settle();
  }

  /** (a new host) everyone heard from: on from the last tic anyone had */
  settle() {
    if (!this.moving || this.moving.waiting.size) return;
    const { upto, theirs } = this.moving;
    this.moving = null;
    let last = this.executed;
    while (this.got.has(last + 1)) last++;
    // (this peer's own: what it hadn't run yet, in order; the others: what each of them missed)
    this.early.clear();
    this.ready = [];
    for (let t = this.executed + 1; t <= last; t++) this.ready.push({ tic: t, cmds: this.got.get(t) });
    for (const [p, u] of upto) for (let t = Math.max(u, last - KEEP) + 1; t <= last; t++) this.send(p, { t: 'tic', tic: t, cmds: this.got.get(t) });
    this.broadcast = last;
    this.checkFrom = last + 1;
    // (the tics after: the commands everyone had made for them, the new host's own among them)
    for (const [t, row] of [...this.pending]) {
      if (t <= last) this.pending.delete(t);
      else for (const p of this.out) if (row[p - 1] === undefined) row[p - 1] = null;
    }
    for (const [t, c] of this.mine) if (t > last) this.collect(this.me, t, c);
    for (const [p, t, c] of theirs) if (t > last) this.collect(p, t, c);
    this.flush();
  }

  /** The next complete tic for the game to run, or null. */
  take() {
    // a guest runs the host's tics strictly in order, whatever order they came in
    for (let next = this.early.get(this.executed + 1 + this.ready.length); next;
      next = this.early.get(this.executed + 1 + this.ready.length)) {
      const tic = this.executed + 1 + this.ready.length;
      this.early.delete(tic);
      this.ready.push({ tic, cmds: next });
    }
    const r = this.ready.shift() ?? null;
    if (r) this.executed = r.tic;
    return r;
  }

  /** After running tic TIC, this peer's game checksum (every 35 tics). */
  report(tic, sum) {
    if (this.host) this.checksum(this.me, tic, sum);
    else this.send(this.hostId, { t: 'sum', tic, sum });
  }

  /** (host) all the checksums for a tic in: they must agree */
  checksum(from, tic, sum) {
    if (tic < this.checkFrom) return;
    let s = this.sums.get(tic);
    if (!s) { s = {}; this.sums.set(tic, s); }
    s[from] = sum;
    // (the players in that tic: one who has dropped out sends nothing, one who's back starts after)
    if (Object.keys(s).length < (this.inTic.get(tic) ?? this.players)) return;
    this.sums.delete(tic);
    this.inTic.delete(tic);
    for (const t of this.inTic.keys()) if (t < tic) this.inTic.delete(t);
    for (const t of this.sums.keys()) if (t < tic) this.sums.delete(t);
    const values = Object.values(s);
    if (values.some((v) => v !== values[0])) {
      const who = Object.entries(s).filter(([, v]) => v !== s[this.me]).map(([p]) => p).join(', ');
      const why = `out of sync at tic ${tic} (player ${who})`;
      this.send('all', { t: 'desync', why });
      this.fail(why);
    }
  }

  fail(why) { this.error = why; }
}

// ── the connection ─────────────────────────────────────────────────────────
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

export { isRoomCode } from '../worker/relay.js';

/**
 * The relay at BASE (worker/relay.js): its ICE servers, and rooms that keep
 * an invite under a short code until the guest's reply comes back.
 */
export function relayClient(base) {
  const root = String(base).endsWith('/') ? String(base) : `${base}/`;
  const call = async (path, body) => {
    const r = await fetch(new URL(path, root), body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new Error(data?.error ?? `the relay said ${r.status}`);
    return { status: r.status, data };
  };
  return {
    base,
    /** ICE servers with TURN credentials of their own (they expire in hours) */
    iceServers: async () => (await call('ice')).data.iceServers,
    /** the host's invite into a new room: its code */
    open: async (invite) => (await call('room', { code: invite })).data.room,
    /** the invite in ROOM */
    invite: async (room) => (await call(`room/${room}`)).data.code,
    /** the guest's reply into ROOM */
    reply: async (room, reply) => { await call(`room/${room}/reply`, { code: reply }); },
    /** the reply, once there is one (polled every EVERY ms while ALIVE()), or null */
    async waitReply(room, alive, every = 1000) {
      while (alive()) {
        const r = await call(`room/${room}/reply`);
        if (r.status === 200) return r.data.code;
        await new Promise((res) => setTimeout(res, every));
      }
      return null;
    },
  };
}

const encode = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
const decode = (s) => JSON.parse(decodeURIComponent(escape(atob(String(s).trim()))));

/** Wait for ICE gathering to finish (or a few seconds: what's there by then will do). */
function gathered(pc, ms = 4000) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
    });
  });
}

/**
 * A data channel to one peer: { send(msg), onmessage, onclose, close() }.
 * Messages are JSON, ordered and reliable.
 */
function wrap(pc, ch) {
  const link = {
    pc, ch,
    onmessage: () => {},
    onclose: () => {},
    dead: false,
    send(m) {
      if (link.dead || ch.readyState !== 'open') return;
      // (a channel on its way down can still say "open", and WebKit throws then: the
      // link is gone, and the game is told so as it would be by the close)
      try {
        ch.send(JSON.stringify(m));
      } catch (err) {
        console.warn('[firebird-doom] a send failed:', err.message);
        link.dead = true;
        link.onclose();
      }
    },
    close() { try { ch.close(); pc.close(); } catch { /* gone */ } },
  };
  ch.onmessage = (e) => link.onmessage(JSON.parse(e.data));
  ch.onclose = () => link.onclose();
  pc.addEventListener('connectionstatechange', () => {
    if (['failed', 'closed'].includes(pc.connectionState)) link.onclose();
  });
  return link;
}

const opened = (ch) => new Promise((resolve, reject) => {
  if (ch.readyState === 'open') { resolve(); return; }
  ch.onopen = () => resolve();
  ch.onerror = (e) => reject(e.error ?? new Error('the connection failed'));
});

/**
 * How long a connection may take to open before it's given up: ICE that finds no way through
 * never says so, and the panel would wait for ever (WebKit on CI, now and then). Firefox on a busy
 * CI runner has taken over 30 s to connect, so a minute.
 */
export const OPEN_TIMEOUT = 60000;

/**
 * Where a connection that never opened had got to, for the message that says so: ICE's and the
 * connection's states, and each side's candidates by type (host – with how many are mDNS .local
 * names –, srflx from STUN, relay from TURN). What WebKit's occasional hang on CI is waiting for
 * shows here (docs/ROADMAP.md, Engine).
 */
export function connectionReport(pc) {
  const kinds = (sdp) => {
    const c = { host: 0, mdns: 0, srflx: 0, prflx: 0, relay: 0 };
    for (const line of String(sdp ?? '').split(/\r?\n/)) {
      const m = /^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (\w+)/.exec(line);
      if (!m) continue;
      c[m[2]] = (c[m[2]] ?? 0) + 1;
      if (m[2] === 'host' && m[1].endsWith('.local')) c.mdns++;
    }
    const parts = ['host', 'srflx', 'prflx', 'relay'].filter((k) => c[k]).map((k) => `${c[k]} ${k}${k === 'host' && c.mdns ? ` (${c.mdns} mDNS)` : ''}`);
    return parts.length ? parts.join(', ') : 'none';
  };
  return `ICE ${pc.iceConnectionState}, gathering ${pc.iceGatheringState}, connection ${pc.connectionState}; `
    + `our candidates: ${kinds(pc.localDescription?.sdp)}; theirs: ${kinds(pc.remoteDescription?.sdp)}`;
}

/** P, or a rejection once MS have gone by first – the connection PC closed then, where it had got to said */
function within(p, ms, pc) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      let report = '';
      try { report = connectionReport(pc); } catch { /* (no report: the message without it) */ }
      try { pc.close(); } catch { /* gone */ }
      reject(new Error(`the connection didn't open in ${Math.round(ms / 1000)} s${report ? ` (${report})` : ''}`));
    }, ms);
  });
  return Promise.race([p.finally(() => clearTimeout(timer)), late]);
}

/**
 * The host's side: an invite code for one guest, and accept(reply) to finish
 * the handshake with their reply code. accept resolves to a link once open.
 */
export async function createInvite({ iceServers = ICE, openTimeout = OPEN_TIMEOUT } = {}) {
  const pc = new RTCPeerConnection({ iceServers });
  const ch = pc.createDataChannel('doom', { ordered: true });
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);
  return {
    code: encode({ v: NET_VERSION, sdp: pc.localDescription.sdp }),
    async accept(reply) {
      const r = decode(reply);
      if (r.v !== NET_VERSION || !r.sdp) throw new Error('not a reply code from this game');
      await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
      await within(opened(ch), openTimeout, pc);
      return wrap(pc, ch);
    },
    cancel() { pc.close(); },
  };
}

/** The guest's side: from the host's invite code, a reply code; link resolves once open. */
export async function acceptInvite(invite, { iceServers = ICE, openTimeout = OPEN_TIMEOUT } = {}) {
  const o = decode(invite);
  if (o.v !== NET_VERSION || !o.sdp) throw new Error('not an invite code from this game');
  const pc = new RTCPeerConnection({ iceServers });
  const channel = new Promise((resolve) => { pc.ondatachannel = (e) => resolve(e.channel); });
  await pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await gathered(pc);
  return {
    reply: encode({ v: NET_VERSION, sdp: pc.localDescription.sdp }),
    // (the host's channel arriving and opening, or a rejection after OPEN_TIMEOUT)
    link: within(channel.then(async (ch) => { await opened(ch); return wrap(pc, ch); }), openTimeout, pc),
  };
}
