import WebTorrent from "webtorrent";
import { EventEmitter } from "node:events";
import path from "node:path";

export const TORRENT_PORT = 42424;
const VIDEO_EXT = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i;

export class TorrentManager extends EventEmitter {
  constructor(downloadDir) {
    super();
    this.dir = downloadDir;
    this.client = new WebTorrent({ torrentPort: TORRENT_PORT });
    this.client.on("error", (e) => this.emit("error", e.message));
    this.torrent = null;
    this.file = null;
    this.timer = null;
    this.gen = 0;
    this.peerAddrs = new Map(); // id du membre de la room -> "ip:port"
  }

  // source : lien magnet (string) ou contenu d'un .torrent (Buffer)
  async start(source) {
    const gen = ++this.gen;
    await this.#teardown();
    if (gen !== this.gen) return;

    const torrent = this.client.add(source, { path: this.dir });
    this.torrent = torrent;
    this.file = null;

    torrent.on("error", (e) => this.emit("error", e.message));
    torrent.on("wire", (wire, addr) =>
      console.log("[torrent] pair connecté:", addr),
    );
    torrent.on("ready", () => {
      const videos = torrent.files.filter((f) => VIDEO_EXT.test(f.name));
      const pool = videos.length ? videos : torrent.files;
      this.file = pool.reduce((a, b) => (b.length > a.length ? b : a));
      for (const f of torrent.files) if (f !== this.file) f.deselect();
      this.file.select();
      console.log(
        "[torrent] fichier choisi:",
        path.join(this.dir, this.file.path),
      );
    });

    // les membres de la room deviennent des pairs dès que l'infohash est connu
    if (torrent.infoHash) this.#addKnownPeers(torrent);
    else torrent.once("infoHash", () => this.#addKnownPeers(torrent));

    this.timer = setInterval(() => this.#tick(), 500);
    this.#tick();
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
      this.emit("update", { phase: "metadata", peers: t.numPeers });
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
    });

    if (done) {
      // on arrête les mises à jour, mais on continue de seeder
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async stop() {
    this.gen++;
    await this.#teardown();
  }

  async #teardown() {
    clearInterval(this.timer);
    this.timer = null;
    this.file = null;
    const t = this.torrent;
    this.torrent = null;
    if (t) await new Promise((resolve) => t.destroy(resolve));
  }
}
