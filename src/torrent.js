import WebTorrent from "webtorrent";
import { EventEmitter } from "node:events";
import path from "node:path";

const VIDEO_EXT = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i;

export class TorrentManager extends EventEmitter {
  constructor(downloadDir) {
    super();
    this.dir = downloadDir;
    this.client = new WebTorrent();
    this.client.on("error", (e) => this.emit("error", e.message));
    this.torrent = null;
    this.file = null;
    this.timer = null;
    this.gen = 0;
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

    this.timer = setInterval(() => this.#tick(), 500);
    this.#tick();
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
