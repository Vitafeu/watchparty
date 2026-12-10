/**
 * @file Torrent of the watch party: a dedicated client on a fixed port (so that members
 * can add each other as peers), cut off from the network once everyone has finished.
 */

import WebTorrent from "webtorrent";
import { EventEmitter } from "node:events";
import path from "node:path";
import { destroyAsync, pickFiles, targetProblem, topLevelName, torrentFiles } from "../torrent/util.js";
import { t } from "../i18n.js";

/** Fixed port of the watch party torrent client. */
export const TORRENT_PORT = 42424;

/**
 * The shared torrent of a room.
 *
 * @fires PartyTorrent#update Progress (`phase`, `progress`, `speed`, `peers`, `path`...), twice per second.
 * @fires PartyTorrent#ready-info File details once the movie file is chosen, for the library.
 * @fires PartyTorrent#net `'idle'`, `'online'`, `'room'` or `'offline'` when the network state changes.
 * @fires PartyTorrent#rejected With the info hash, when the torrent is refused before any write.
 * @fires PartyTorrent#error With a message.
 */
export class PartyTorrent extends EventEmitter {
  /**
   * @param {string} downloadDir Movies folder.
   * @param {{ ownedRoot?: (infoHash: string, dir: string) => string|null }} [opts] Returns the name
   *   already recorded in the library for a torrent (allows resuming into existing files).
   */
  constructor(downloadDir, { ownedRoot = () => null } = {}) {
    super();
    this.dir = downloadDir;
    this.ownedRoot = ownedRoot;
    this.client = null;
    this.clientMode = null; // "public" | "room"
    this.netState = "idle"; // idle | online | room | offline
    this.torrent = null;
    this.source = null; // original source (magnet link or .torrent)
    this.metadata = null; // .torrent content, to reopen without the public network
    this.info = null; // { infoHash, name, length, path } once the file is chosen
    this.file = null;
    this.timer = null;
    this.gen = 0;
    this.peerAddrs = new Map(); // room member id -> "ip:port"
  }

  /**
   * Starts downloading (or checking) the movie on the public network.
   *
   * @param {string|Buffer} source Magnet link or .torrent content.
   * @param {{ dir?: string, want?: { season: number, episode: number|null }|null }} [opts] Folder where the
   *   movie is (or will be), and for a series the episode to watch (only that file is downloaded).
   */
  async start(source, { dir, want = null } = {}) {
    if (dir) this.dir = dir;
    this.want = want;
    this.source = source;
    this.metadata = null;
    this.info = null;
    await this.#open(source, "public", false);
  }

  /**
   * Reopens the downloaded torrent in private mode (room members only), to serve
   * someone who arrives later.
   */
  async reopenForSeeding() {
    if (!this.info) return;
    await this.#open(this.metadata ?? this.source, "room", true);
  }

  /** Cuts the whole torrent network (DHT, trackers, peers, listening port). The files stay. */
  async closeNetwork() {
    this.gen++;
    await this.#teardown();
    await this.#destroyClient();
    this.#setNet("offline");
    console.log("[torrent] torrent network closed");
  }

  /** Stops everything and forgets the current movie. */
  async stop() {
    this.gen++;
    await this.#teardown();
    await this.#destroyClient();
    this.source = null;
    this.metadata = null;
    this.info = null;
    this.#setNet("idle");
  }

  /**
   * Adds a room member as a torrent peer.
   *
   * @param {string} id Member id.
   * @param {string} addr "ip:port" (IPv6 in brackets).
   */
  addPeer(id, addr) {
    this.peerAddrs.set(id, addr);
    if (this.torrent?.infoHash) this.#tryAdd(this.torrent, addr);
  }

  /**
   * Removes a member who left the room.
   *
   * @param {string} id Member id.
   */
  removePeer(id) {
    const addr = this.peerAddrs.get(id);
    if (!addr) return;
    this.peerAddrs.delete(id);
    try {
      this.torrent?.removePeer(addr);
    } catch {}
  }

  /** Forgets every member address. */
  clearPeers() {
    this.peerAddrs.clear();
  }

  /**
   * @param {'idle'|'online'|'room'|'offline'} state New network state; emits `net` if it changed.
   */
  #setNet(state) {
    if (state === this.netState) return;
    this.netState = state;
    this.emit("net", state);
  }

  /**
   * Returns a client in the right mode, replacing the current one if needed.
   *
   * @param {'public'|'room'} mode `room` = no DHT, trackers or local discovery: members only.
   * @returns {Promise<WebTorrent>} Client.
   */
  async #ensureClient(mode) {
    if (this.client && this.clientMode === mode) return this.client;
    await this.#destroyClient();

    // No web seeds: their addresses come from the torrent, hence from the host
    const opts = { torrentPort: TORRENT_PORT, webSeeds: false };
    if (mode === "room") {
      // No contact with the public network: only the members added by hand
      Object.assign(opts, {
        dht: false,
        tracker: false,
        lsd: false,
      });
    }
    const client = new WebTorrent(opts);
    client.on("error", (e) => this.emit("error", e.message));
    this.client = client;
    this.clientMode = mode;
    return client;
  }

  /** Destroys the current client. */
  async #destroyClient() {
    const c = this.client;
    this.client = null;
    this.clientMode = null;
    if (c) await destroyAsync(c);
  }

  /**
   * Opens the torrent in a client of the given mode.
   *
   * @param {string|Buffer} source Magnet link or .torrent content.
   * @param {'public'|'room'} mode Network mode.
   * @param {boolean} seedOnly True when the file is already complete (no progress tracking).
   */
  async #open(source, mode, seedOnly) {
    const gen = ++this.gen;
    await this.#teardown();
    if (gen !== this.gen) return;
    const client = await this.#ensureClient(mode);
    if (gen !== this.gen) return;

    const torrent = client.add(source, { path: this.dir });
    this.torrent = torrent;
    this.file = null;
    this.#setNet(mode === "public" ? "online" : "room");
    console.log(`[torrent] network: ${this.netState}`);

    torrent.on("error", (e) => this.emit("error", e.message));
    // Before any write: no overwriting of existing files, no hidden name, a video
    const dir = this.dir;
    torrent.once("metadata", () => {
      if (this.torrent !== torrent) return;
      const problem = targetProblem(torrent, dir, this.ownedRoot(torrent.infoHash, dir));
      if (!problem) return;
      torrent.destroy();
      this.emit("error", t(problem.key, problem.vars));
      this.emit("rejected", torrent.infoHash);
    });
    torrent.on("wire", (wire, addr) =>
      console.log("[torrent] peer connected:", addr),
    );
    torrent.on("ready", () => {
      if (this.torrent !== torrent) return;
      try {
        this.metadata = Buffer.from(torrent.torrentFile);
      } catch {}
      // The party watches a single file: the movie, or the chosen episode
      const picked = pickFiles(torrent, this.want ?? null);
      if (!picked) return this.emit("error", t("err.noVideo"));
      this.file = picked.files[0];
      for (const f of picked.files.slice(1)) f.deselect();
      this.info = {
        infoHash: torrent.infoHash,
        name: this.file.name,
        length: this.file.length,
        path: path.join(this.dir, this.file.path),
      };
      console.log("[torrent] chosen file:", this.info.path);
      this.emit("ready-info", {
        infoHash: torrent.infoHash,
        dir: this.dir,
        rootName: topLevelName(torrent),
        files: torrentFiles(torrent),
        filePath: this.file.path,
        fileSize: this.file.length,
        episodes: picked.episodes.slice(0, 1),
        torrentFile: this.metadata,
      });
    });

    // Room members become peers as soon as the info hash is known
    if (torrent.infoHash) this.#addKnownPeers(torrent);
    else torrent.once("infoHash", () => this.#addKnownPeers(torrent));

    if (seedOnly && this.info) {
      // The whole file is already here: no progress tracking, just seeding
      const i = this.info;
      this.emit("update", {
        phase: "done",
        name: i.name,
        progress: 1,
        downloaded: i.length,
        length: i.length,
        speed: 0,
        peers: 0,
        path: i.path,
        infoHash: i.infoHash,
        mode: this.clientMode,
      });
    } else {
      this.timer = setInterval(() => this.#tick(), 500);
      this.#tick();
    }
  }

  /**
   * @param {object} torrent WebTorrent torrent to add every known member to.
   */
  #addKnownPeers(torrent) {
    for (const addr of this.peerAddrs.values()) this.#tryAdd(torrent, addr);
  }

  /**
   * @param {object} torrent WebTorrent torrent.
   * @param {string} addr "ip:port" of a member.
   */
  #tryAdd(torrent, addr) {
    try {
      torrent.addPeer(addr);
      console.log("[torrent] addPeer", addr);
    } catch (e) {
      console.log("[torrent] addPeer failed", addr, e.message);
    }
  }

  /** Emits the progress of the current torrent. */
  #tick() {
    const t = this.torrent;
    if (!t) return;

    if (!this.file) {
      this.emit("update", {
        phase: "metadata",
        peers: t.numPeers,
        infoHash: t.infoHash,
        mode: this.clientMode,
      });
      return;
    }

    const f = this.file;
    const done = f.progress >= 1;
    this.emit("update", {
      phase: done ? "done" : "downloading",
      name: f.name,
      progress: f.progress,
      downloaded: f.downloaded,
      length: f.length,
      speed: t.downloadSpeed,
      peers: t.numPeers,
      path: path.join(this.dir, f.path),
      infoHash: t.infoHash,
      mode: this.clientMode,
    });

    if (done) {
      // Stop the updates (seeding goes on until the network is closed)
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Closes the current torrent (the client stays). */
  async #teardown() {
    clearInterval(this.timer);
    this.timer = null;
    this.file = null;
    const t = this.torrent;
    this.torrent = null;
    if (t) await destroyAsync(t);
  }
}
