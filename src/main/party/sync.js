/**
 * @file Play / pause / seek synchronization between the members of a room.
 *
 * Clocks are compared NTP-style (ping/pong) so that a command carries the time it was
 * sent, and the latency can be compensated when the movie is playing.
 */

import { EventEmitter } from "node:events";

// High-resolution clock, unaffected by system time jumps
const now = () => performance.timeOrigin + performance.now();

const BURST = 8; // pings sent when a member connects
const BURST_GAP = 150; // ms between two pings of the burst
const PING_INTERVAL = 5000; // ms between two regular pings
const WINDOW = 12; // samples kept per member
const IGNORE_MS = 1000; // anti-loop window after a remote command
const TOL_PLAY = 0.25; // s of drift tolerated while playing before seeking
const TOL_PAUSE = 0.05; // s of drift tolerated while paused
const TOL_LOCKED = 1.5; // s of drift tolerated before bringing a locked guest back to the room
const ENFORCE_DELAY = 120; // ms: let mpv finish its action before undoing it
const MAX_ELAPSED = 5; // s max of latency compensation

const KINDS = ["play", "pause", "seek"];

/**
 * Keeps the local mpv in sync with the room.
 *
 * @fires SyncManager#remote `{ name, kind, pos }` when a remote command is applied.
 */
export class SyncManager extends EventEmitter {
  /**
   * @param {import('./room.js').Room} room Room to exchange commands with.
   * @param {import('../player/mpv.js').MpvPlayer} player Local player.
   */
  constructor(room, player) {
    super();
    this.room = room;
    this.player = player;
    this.clocks = new Map(); // peerId -> { offset, rtt, samples, logged }
    this.timers = new Set();
    this.ignoreUntil = { pause: 0, seek: 0 };
    this.pendingSeek = false;
    this.lastPause = player.state.pause;
    this.queue = Promise.resolve();

    // Last known state of the room: { pos, pause, at } (at = local clock)
    this.reference = null;
    // True if we may not control playback (guest, control turned off)
    this.locked = false;
    this.enforceTimer = null;

    // --- Local mpv events -> broadcast to the others ---
    this.onPause = (paused) => {
      const changed = paused !== this.lastPause;
      this.lastPause = paused;
      if (!changed) return;
      if (this.locked) {
        // mpv pauses by itself at the end: do not fight it
        if (!player.state.ended) this.#enforce();
        return;
      }
      if (now() < this.ignoreUntil.pause) return; // echo of a remote command
      if (player.state.ended) return; // mpv pauses by itself at the end
      this.#broadcast(paused ? "pause" : "play");
    };
    this.onSeek = () => {
      if (this.locked) return;
      if (now() < this.ignoreUntil.seek) return;
      this.pendingSeek = true; // the new position is only known at playback-restart
    };
    this.onRestart = () => {
      if (this.locked) return this.#enforce();
      if (!this.pendingSeek) return;
      this.pendingSeek = false;
      this.#broadcast("seek");
    };
    this.onReady = () => {
      // mpv just opened here (paused, at 0): ask the room where it is
      this.reference = { pos: 0, pause: true, at: now() };
      this.room.broadcast({ t: "sreq" });
    };
    this.onClose = () => {
      this.lastPause = true;
      this.pendingSeek = false;
      this.reference = null;
    };

    player.on("pause", this.onPause);
    player.on("seek", this.onSeek);
    player.on("playback-restart", this.onRestart);
    player.on("ready", this.onReady);
    player.on("close", this.onClose);

    this.pingTimer = setInterval(() => {
      room.broadcast({ t: "ping", t0: now() });
    }, PING_INTERVAL);
  }

  /**
   * Another file was loaded in the open player (next episode of a season): everyone starts
   * again from the beginning, paused. The pause and seek that mpv makes while loading are
   * not sent to the room.
   */
  reset() {
    const until = now() + 2000;
    this.ignoreUntil = { pause: until, seek: until };
    this.pendingSeek = false;
    this.lastPause = true;
    this.reference = { pos: 0, pause: true, at: now() };
    clearTimeout(this.enforceTimer);
  }

  /** Stops listening to the player and cancels every timer. */
  destroy() {
    this.player.off("pause", this.onPause);
    this.player.off("seek", this.onSeek);
    this.player.off("playback-restart", this.onRestart);
    this.player.off("ready", this.onReady);
    this.player.off("close", this.onClose);
    clearInterval(this.pingTimer);
    clearTimeout(this.enforceTimer);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /**
   * Called when the right to control playback changes.
   * When locked, local commands are undone and never broadcast.
   *
   * @param {boolean} locked True if the user may not control playback.
   */
  setLocked(locked) {
    locked = !!locked;
    if (locked === this.locked) return;
    this.locked = locked;
    const p = this.player;
    if (locked && !this.reference && p.proc && p.sock) {
      this.reference = { pos: p.state.pos, pause: p.state.pause, at: now() };
    }
  }

  /**
   * Called by the party controller for every message received from a member.
   *
   * @param {object} peer Member who sent it.
   * @param {object} m Message (`hello`, `ping`, `pong`, `ps`, `sreq`; others are ignored).
   */
  onMessage(peer, m) {
    switch (m.t) {
      case "hello":
        this.#burst(peer.id);
        break;
      case "ping":
        this.room.sendTo(peer.id, { t: "pong", t0: m.t0, t1: now() });
        break;
      case "pong":
        this.#onPong(peer.id, m);
        break;
      case "ps":
        this.#enqueue(peer, m);
        break;
      case "sreq":
        this.#answerRequest(peer);
        break;
    }
  }

  // --- Clocks (NTP-style ping/pong) ---

  /**
   * Sends a burst of pings to a member who just connected.
   *
   * @param {string} id Member id.
   */
  #burst(id) {
    for (let i = 0; i < BURST; i++) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.room.sendTo(id, { t: "ping", t0: now() });
      }, i * BURST_GAP);
      this.timers.add(timer);
    }
  }

  /**
   * Records a clock sample; the sample with the smallest round trip wins.
   *
   * @param {string} id Member id.
   * @param {{ t0: number, t1: number }} m Our send time and the member's clock time.
   */
  #onPong(id, m) {
    if (typeof m.t0 !== "number" || typeof m.t1 !== "number") return;
    const rtt = now() - m.t0;
    if (rtt < 0 || rtt > 5000) return;

    // Offset = member's clock - our clock
    const offset = m.t1 - (m.t0 + rtt / 2);

    const entry = this.clocks.get(id) ?? {
      samples: [],
      offset: undefined,
      rtt: Infinity,
      logged: false,
    };
    entry.samples.push({ rtt, offset });
    if (entry.samples.length > WINDOW) entry.samples.shift();

    // The best sample is the one with the smallest RTT
    const best = entry.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    entry.offset = best.offset;
    entry.rtt = best.rtt;
    this.clocks.set(id, entry);

    if (!entry.logged && entry.samples.length >= BURST) {
      entry.logged = true;
      console.log(
        `[sync] clock ${id.slice(0, 6)} | offset: ${entry.offset.toFixed(1)} ms | rtt: ${entry.rtt.toFixed(1)} ms`,
      );
    }
  }

  // --- Local broadcast ---

  /**
   * Broadcasts the local playback state after a local action.
   *
   * @param {'play'|'pause'|'seek'} kind Action.
   */
  #broadcast(kind) {
    const s = this.player.state;
    this.reference = { pos: s.pos, pause: s.pause, at: now() };
    this.room.broadcast({
      t: "ps",
      kind,
      pause: s.pause,
      pos: s.pos,
      at: now(),
    });
  }

  /**
   * A member just opened mpv and asks where playback is.
   *
   * @param {object} peer Member who asked.
   */
  #answerRequest(peer) {
    const p = this.player;
    if (!p.proc || !p.sock) return;
    const s = p.state;
    this.room.sendTo(peer.id, {
      t: "ps",
      kind: "seek",
      pause: s.pause,
      pos: s.pos,
      at: now(),
    });
  }

  // --- Applying remote commands ---

  /**
   * Validates a remote command and queues it.
   *
   * @param {object} peer Member who sent it.
   * @param {{ kind: string, pause: boolean, pos: number, at: number }} m Command.
   */
  #enqueue(peer, m) {
    const valid =
      KINDS.includes(m.kind) &&
      typeof m.pause === "boolean" &&
      Number.isFinite(m.pos) &&
      m.pos >= 0 &&
      typeof m.at === "number";
    if (!valid) return;
    // Queue: commands are applied in order
    this.queue = this.queue
      .then(() => this.#apply(peer, m))
      .catch((e) => console.log("[sync] failed:", e.message));
  }

  /**
   * Ignores the local echo of a command for a short time.
   *
   * @param {'pause'|'seek'} kind Event to ignore.
   */
  #mute(kind) {
    this.ignoreUntil[kind] = now() + IGNORE_MS;
  }

  /**
   * Applies a remote command to mpv, compensating the latency when playing.
   *
   * @param {object} peer Member who sent it.
   * @param {{ kind: string, pause: boolean, pos: number, at: number }} m Validated command.
   */
  async #apply(peer, m) {
    const p = this.player;
    if (!p.proc || !p.sock) return; // mpv is not open here

    const clock = this.clocks.get(peer.id);

    // Remember the room's state: it is the reference of a locked guest
    this.reference = {
      pos: m.pos,
      pause: m.pause,
      at: !m.pause && clock?.offset !== undefined ? m.at - clock.offset : now(),
    };

    // Expected position now, compensating the latency if the movie is playing
    const computeTarget = () => {
      if (m.pause || clock?.offset === undefined) return m.pos;
      const elapsed = (now() - (m.at - clock.offset)) / 1000;
      return m.pos + Math.min(Math.max(elapsed, 0), MAX_ELAPSED);
    };

    const tol = m.pause ? TOL_PAUSE : TOL_PLAY;
    const needSeek =
      m.kind === "seek" || Math.abs(p.state.pos - computeTarget()) > tol;
    const needPause = p.state.pause !== m.pause;

    this.emit("remote", { name: peer.name, kind: m.kind, pos: m.pos });

    if (m.pause) {
      // Freeze first, then move to the exact frame
      if (needPause) {
        this.#mute("pause");
        await p.setPause(true);
      }
      if (needSeek) {
        this.#mute("seek");
        await p.seek(computeTarget());
      }
    } else {
      // Move first, then play
      if (needSeek) {
        this.#mute("seek");
        await p.seek(computeTarget());
      }
      if (needPause) {
        this.#mute("pause");
        await p.setPause(false);
      }
    }
  }

  // --- Locked guest: every local command is undone ---

  /** Schedules a return to the room's state, shortly after a local action. */
  #enforce() {
    clearTimeout(this.enforceTimer);
    this.enforceTimer = setTimeout(() => {
      this.queue = this.queue
        .then(() => this.#restoreReference())
        .catch((e) => console.log("[sync] failed:", e.message));
    }, ENFORCE_DELAY);
  }

  /** Brings mpv back to the room's state (pause/play and position) if it drifted. */
  async #restoreReference() {
    const p = this.player;
    const ref = this.reference;
    if (!this.locked || !ref || !p.proc || !p.sock || p.state.ended) return;

    let target = ref.pause
      ? ref.pos
      : ref.pos + Math.max(0, (now() - ref.at) / 1000);
    if (p.state.duration > 0) target = Math.min(target, p.state.duration);

    const needPause = p.state.pause !== ref.pause;
    const needSeek = Math.abs(p.state.pos - target) > TOL_LOCKED;
    if (!needPause && !needSeek) return;

    console.log("[sync] local command undone (control reserved to the host)");

    if (ref.pause) {
      if (needPause) await p.setPause(true);
      if (needSeek) await p.seek(target);
    } else {
      if (needSeek) await p.seek(target);
      if (needPause) await p.setPause(false);
    }
  }
}