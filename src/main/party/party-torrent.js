import WebTorrent from "webtorrent";
import { EventEmitter } from "node:events";
import path from "node:path";
import { destroyAsync, pickMainFile, targetProblem, topLevelName, torrentFiles } from "../torrent/util.js";
import { t } from "../i18n.js";

export const TORRENT_PORT = 42424;

// Torrent de la watchparty : un client dédié (port fixe pour que les membres
// s'ajoutent comme pairs), coupé du réseau quand tout le monde a fini.
export class PartyTorrent extends EventEmitter {
  // ownedRoot(infoHash, dir) : nom déjà enregistré dans la librairie pour ce torrent
  constructor(downloadDir, { ownedRoot = () => null } = {}) {
    super();
    this.dir = downloadDir;
    this.ownedRoot = ownedRoot;
    this.client = null;
    this.clientMode = null; // "public" | "room"
    this.netState = "idle"; // idle | online | room | offline
    this.torrent = null;
    this.source = null; // source d'origine (magnet ou .torrent)
    this.metadata = null; // contenu du .torrent, pour rouvrir sans réseau public
    this.info = null; // { infoHash, name, length, path } une fois le fichier choisi
    this.file = null;
    this.timer = null;
    this.gen = 0;
    this.peerAddrs = new Map(); // id du membre de la room -> "ip:port"
  }

  // source : lien magnet (string) ou contenu d'un .torrent (Buffer)
  // dir : dossier où se trouve (ou ira) le film
  async start(source, { dir } = {}) {
    if (dir) this.dir = dir;
    this.source = source;
    this.metadata = null;
    this.info = null;
    await this.#open(source, "public", false);
  }

  // Rouvre le torrent déjà téléchargé en mode privé (membres de la room uniquement),
  // pour servir quelqu'un qui arrive après coup.
  async reopenForSeeding() {
    if (!this.info) return;
    await this.#open(this.metadata ?? this.source, "room", true);
  }

  // Coupe tout le réseau torrent (DHT, trackers, pairs, port d'écoute). Les fichiers restent.
  async closeNetwork() {
    this.gen++;
    await this.#teardown();
    await this.#destroyClient();
    this.#setNet("offline");
    console.log("[torrent] réseau torrent coupé");
  }

  async stop() {
    this.gen++;
    await this.#teardown();
    await this.#destroyClient();
    this.source = null;
    this.metadata = null;
    this.info = null;
    this.#setNet("idle");
  }

  addPeer(id, addr) {
    this.peerAddrs.set(id, addr);
    if (this.torrent?.infoHash) this.#tryAdd(this.torrent, addr);
  }

  removePeer(id) {
    const addr = this.peerAddrs.get(id);
    if (!addr) return;
    this.peerAddrs.delete(id);
    try {
      this.torrent?.removePeer(addr);
    } catch {}
  }

  clearPeers() {
    this.peerAddrs.clear();
  }

  #setNet(state) {
    if (state === this.netState) return;
    this.netState = state;
    this.emit("net", state);
  }

  async #ensureClient(mode) {
    if (this.client && this.clientMode === mode) return this.client;
    await this.#destroyClient();

    // pas de web seeds : leurs adresses viennent du torrent, donc du host
    const opts = { torrentPort: TORRENT_PORT, webSeeds: false };
    if (mode === "room") {
      // aucun contact avec le réseau public : seulement les membres ajoutés à la main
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

  async #destroyClient() {
    const c = this.client;
    this.client = null;
    this.clientMode = null;
    if (c) await destroyAsync(c);
  }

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
    console.log(`[torrent] réseau: ${this.netState}`);

    torrent.on("error", (e) => this.emit("error", e.message));
    // avant toute écriture : pas d'écrasement de fichiers existants, pas de nom caché, une vidéo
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
      console.log("[torrent] pair connecté:", addr),
    );
    torrent.on("ready", () => {
      if (this.torrent !== torrent) return;
      try {
        this.metadata = Buffer.from(torrent.torrentFile);
      } catch {}
      this.file = pickMainFile(torrent);
      if (!this.file) return this.emit("error", t("err.noVideo"));
      this.info = {
        infoHash: torrent.infoHash,
        name: this.file.name,
        length: this.file.length,
        path: path.join(this.dir, this.file.path),
      };
      console.log("[torrent] fichier choisi:", this.info.path);
      this.emit("ready-info", {
        infoHash: torrent.infoHash,
        dir: this.dir,
        rootName: topLevelName(torrent),
        files: torrentFiles(torrent),
        filePath: this.file.path,
        fileSize: this.file.length,
        torrentFile: this.metadata,
      });
    });

    // les membres de la room deviennent des pairs dès que l'infohash est connu
    if (torrent.infoHash) this.#addKnownPeers(torrent);
    else torrent.once("infoHash", () => this.#addKnownPeers(torrent));

    if (seedOnly && this.info) {
      // on a déjà tout le fichier : pas de suivi de progression, juste du seed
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

  #addKnownPeers(torrent) {
    for (const addr of this.peerAddrs.values()) this.#tryAdd(torrent, addr);
  }

  #tryAdd(torrent, addr) {
    try {
      torrent.addPeer(addr);
      console.log("[torrent] addPeer", addr);
    } catch (e) {
      console.log("[torrent] addPeer échec", addr, e.message);
    }
  }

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
      // on arrête les mises à jour (le seed continue tant que le réseau n'est pas coupé)
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async #teardown() {
    clearInterval(this.timer);
    this.timer = null;
    this.file = null;
    const t = this.torrent;
    this.torrent = null;
    if (t) await destroyAsync(t);
  }
}
