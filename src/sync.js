import { EventEmitter } from "node:events";

// horloge à haute résolution, indépendante des sauts d'heure système
const now = () => performance.timeOrigin + performance.now();

const BURST = 8; // pings envoyés à la connexion d'un membre
const BURST_GAP = 150; // ms entre deux pings du burst
const PING_INTERVAL = 5000; // ms entre deux pings réguliers
const WINDOW = 12; // nombre d'échantillons gardés par membre
const IGNORE_MS = 1000; // fenêtre anti-boucle après une commande distante
const TOL_PLAY = 0.25; // s d'écart toléré en lecture avant de seek
const TOL_PAUSE = 0.05; // s d'écart toléré en pause
const TOL_LOCKED = 1.5; // s d'écart toléré avant de ramener un invité verrouillé sur la room
const ENFORCE_DELAY = 120; // ms : laisse mpv finir son action avant de la défaire
const MAX_ELAPSED = 5; // s max de compensation de latence

const KINDS = ["play", "pause", "seek"];

export class SyncManager extends EventEmitter {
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

    // dernier état connu de la room : { pos, pause, at } (at = horloge locale)
    this.reference = null;
    // vrai si on n'a pas le droit de contrôler la lecture (invité, contrôle coupé)
    this.locked = false;
    this.enforceTimer = null;

    // --- événements locaux de mpv -> diffusion aux autres ---
    this.onPause = (paused) => {
      const changed = paused !== this.lastPause;
      this.lastPause = paused;
      if (!changed) return;
      if (this.locked) {
        // mpv se met en pause tout seul à la fin : on ne s'y oppose pas
        if (!player.state.ended) this.#enforce();
        return;
      }
      if (now() < this.ignoreUntil.pause) return; // écho d'une commande distante
      if (player.state.ended) return; // mpv se met en pause tout seul à la fin
      this.#broadcast(paused ? "pause" : "play");
    };
    this.onSeek = () => {
      if (this.locked) return;
      if (now() < this.ignoreUntil.seek) return;
      this.pendingSeek = true; // la nouvelle position n'est connue qu'au playback-restart
    };
    this.onRestart = () => {
      if (this.locked) return this.#enforce();
      if (!this.pendingSeek) return;
      this.pendingSeek = false;
      this.#broadcast("seek");
    };
    this.onReady = () => {
      // mpv vient de s'ouvrir chez nous (en pause, à 0) : on demande où en est la room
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

  // Appelé quand le droit de contrôler la lecture change.
  // Verrouillé : les commandes locales sont annulées et jamais diffusées.
  setLocked(locked) {
    locked = !!locked;
    if (locked === this.locked) return;
    this.locked = locked;
    const p = this.player;
    if (locked && !this.reference && p.proc && p.sock) {
      this.reference = { pos: p.state.pos, pause: p.state.pause, at: now() };
    }
  }

  // appelé par main.js pour chaque message reçu d'un membre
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

  // --- horloges (ping/pong façon NTP) ---

  #burst(id) {
    for (let i = 0; i < BURST; i++) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.room.sendTo(id, { t: "ping", t0: now() });
      }, i * BURST_GAP);
      this.timers.add(timer);
    }
  }

  #onPong(id, m) {
    if (typeof m.t0 !== "number" || typeof m.t1 !== "number") return;
    const rtt = now() - m.t0;
    if (rtt < 0 || rtt > 5000) return;

    // décalage = horloge du membre - notre horloge
    const offset = m.t1 - (m.t0 + rtt / 2);

    const entry = this.clocks.get(id) ?? {
      samples: [],
      offset: undefined,
      rtt: Infinity,
      logged: false,
    };
    entry.samples.push({ rtt, offset });
    if (entry.samples.length > WINDOW) entry.samples.shift();

    // le meilleur échantillon est celui avec le plus petit RTT
    const best = entry.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    entry.offset = best.offset;
    entry.rtt = best.rtt;
    this.clocks.set(id, entry);

    if (!entry.logged && entry.samples.length >= BURST) {
      entry.logged = true;
      console.log(
        `[sync] horloge ${id.slice(0, 6)} | décalage: ${entry.offset.toFixed(1)} ms | rtt: ${entry.rtt.toFixed(1)} ms`,
      );
    }
  }

  // --- diffusion locale ---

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

  // un membre vient d'ouvrir mpv et demande où en est la lecture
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

  // --- application des commandes distantes ---

  #enqueue(peer, m) {
    const valid =
      KINDS.includes(m.kind) &&
      typeof m.pause === "boolean" &&
      Number.isFinite(m.pos) &&
      m.pos >= 0 &&
      typeof m.at === "number";
    if (!valid) return;
    // file d'attente : les commandes sont appliquées dans l'ordre
    this.queue = this.queue
      .then(() => this.#apply(peer, m))
      .catch((e) => console.log("[sync] échec:", e.message));
  }

  #mute(kind) {
    this.ignoreUntil[kind] = now() + IGNORE_MS;
  }

  async #apply(peer, m) {
    const p = this.player;
    if (!p.proc || !p.sock) return; // mpv n'est pas ouvert chez nous

    const clock = this.clocks.get(peer.id);

    // on retient l'état de la room : c'est la référence d'un invité verrouillé
    this.reference = {
      pos: m.pos,
      pause: m.pause,
      at: !m.pause && clock?.offset !== undefined ? m.at - clock.offset : now(),
    };

    // position attendue maintenant, en compensant la latence si le film tourne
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
      // on fige d'abord, puis on se place sur l'image exacte
      if (needPause) {
        this.#mute("pause");
        await p.setPause(true);
      }
      if (needSeek) {
        this.#mute("seek");
        await p.seek(computeTarget());
      }
    } else {
      // on se place d'abord, puis on lance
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

  // --- invité verrouillé : on annule toute commande locale ---

  #enforce() {
    clearTimeout(this.enforceTimer);
    this.enforceTimer = setTimeout(() => {
      this.queue = this.queue
        .then(() => this.#restoreReference())
        .catch((e) => console.log("[sync] échec:", e.message));
    }, ENFORCE_DELAY);
  }

  // ramène mpv sur l'état de la room (pause/lecture + position) s'il en a dévié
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

    console.log("[sync] commande locale annulée (contrôle réservé au host)");

    if (ref.pause) {
      if (needPause) await p.setPause(true);
      if (needSeek) await p.seek(target);
    } else {
      if (needSeek) await p.seek(target);
      if (needPause) await p.setPause(false);
    }
  }
}