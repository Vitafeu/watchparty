import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// 1) variable d'environnement, 2) mpv embarqué dans l'app, 3) mpv du système
function resolveMpv() {
  if (process.env.WATCHPARTY_MPV) return process.env.WATCHPARTY_MPV;
  const exe = process.platform === "win32" ? "mpv.exe" : "mpv";
  if (process.resourcesPath) {
    const bundled = path.join(process.resourcesPath, "mpv", exe);
    if (fs.existsSync(bundled)) return bundled;
  }
  return "mpv";
}

const MPV_BIN = resolveMpv();
console.log("[mpv] binaire:", MPV_BIN);

const OBSERVED = [
  "pause",
  "time-pos",
  "duration",
  "paused-for-cache",
  "eof-reached",
];

export class MpvPlayer extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.sock = null;
    this.reqId = 0;
    this.pending = new Map();
    this.lastEmit = 0;
    this.state = {
      pause: true,
      pos: 0,
      duration: 0,
      buffering: false,
      ended: false,
    };
    this.sockPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\watchparty-mpv-${process.pid}`
        : path.join(os.tmpdir(), `watchparty-mpv-${process.pid}.sock`);
  }

  // Ouvre un fichier (en pause). Réutilise la fenêtre mpv si elle existe déjà.
  async open(file) {
    if (this.proc && !this.sock) return; // mpv est en train de démarrer
    if (this.proc && this.sock) {
      await this.command("loadfile", file, "replace");
      await this.setPause(true);
      return;
    }
    this.#spawn(file);
  }

  setPause(pause) {
    return this.command("set_property", "pause", !!pause);
  }

  seek(seconds) {
    return this.command("seek", seconds, "absolute+exact");
  }

  seekRelative(delta) {
    return this.command("seek", delta, "relative+exact");
  }

  quit() {
    this.proc?.kill();
  }

  command(...args) {
    return new Promise((resolve, reject) => {
      if (!this.sock) return reject(new Error("mpv pas prêt"));
      const id = ++this.reqId;
      this.pending.set(id, { resolve, reject });
      this.#write({ command: args, request_id: id });
    });
  }

  #write(obj) {
    this.sock.write(JSON.stringify(obj) + "\n");
  }

  #spawn(file) {
    try {
      fs.unlinkSync(this.sockPath);
    } catch {}

    const args = [
      "--input-ipc-server=" + this.sockPath,
      "--pause=yes",
      "--keep-open=yes",
      "--hwdec=auto-safe",
      "--title=WatchParty",
      "--",
      file,
    ];
    const proc = spawn(MPV_BIN, args, { stdio: "ignore" });
    this.proc = proc;

    proc.on("error", (e) => {
      if (this.proc !== proc) return;
      this.emit(
        "error",
        e.code === "ENOENT"
          ? "mpv introuvable. Installe-le (Linux : sudo dnf install mpv) ou définis WATCHPARTY_MPV."
          : e.message,
      );
      this.#cleanup();
    });
    proc.on("exit", () => {
      if (this.proc === proc) this.#cleanup();
    });

    this.#connect(proc);
  }

  // mpv met un moment à créer son socket : on réessaie jusqu'à 5 s
  #connect(proc, attempt = 0) {
    if (this.proc !== proc) return;
    const sock = net.connect(this.sockPath);
    let connected = false;

    sock.once("connect", () => {
      connected = true;
      if (this.proc !== proc) return sock.destroy();
      this.#onConnected(sock);
    });
    sock.on("error", () => {
      if (connected || this.proc !== proc) return;
      if (attempt < 50) setTimeout(() => this.#connect(proc, attempt + 1), 100);
      else this.emit("error", "Connexion IPC à mpv impossible");
    });
  }

  #onConnected(sock) {
    this.sock = sock;
    const decoder = new StringDecoder("utf8");
    let buf = "";

    sock.on("data", (data) => {
      buf += decoder.write(data);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          this.#onMessage(JSON.parse(line));
        } catch {}
      }
    });

    OBSERVED.forEach((name, i) => {
      this.#write({ command: ["observe_property", i + 1, name] });
    });
    this.emit("ready");
  }

  #onMessage(msg) {
    // réponse à une commande
    if (msg.request_id !== undefined) {
      const p = this.pending.get(msg.request_id);
      if (p) {
        this.pending.delete(msg.request_id);
        if (msg.error === "success") p.resolve(msg.data);
        else p.reject(new Error(msg.error));
      }
      return;
    }

    // événement
    if (msg.event === "property-change") this.#onProperty(msg.name, msg.data);
    else if (msg.event === "seek") this.emit("seek");
    else if (msg.event === "playback-restart")
      this.emit("playback-restart", this.state.pos);
  }

  #onProperty(name, value) {
    const s = this.state;
    let force = false;

    if (name === "pause") {
      s.pause = !!value;
      force = true;
      this.emit("pause", s.pause);
    } else if (name === "time-pos") {
      s.pos = value ?? 0;
    } else if (name === "duration") {
      s.duration = value ?? 0;
      force = true;
    } else if (name === "paused-for-cache") {
      s.buffering = !!value;
      force = true;
      this.emit("buffering", s.buffering);
    } else if (name === "eof-reached") {
      s.ended = !!value;
      force = true;
    }

    // la position arrive à chaque image : on limite à ~4 mises à jour par seconde
    const now = Date.now();
    if (force || now - this.lastEmit >= 250) {
      this.lastEmit = now;
      this.emit("state", { ...s });
    }
  }

  #cleanup() {
    const sock = this.sock;
    this.proc = null;
    this.sock = null;
    for (const p of this.pending.values()) p.reject(new Error("mpv fermé"));
    this.pending.clear();
    sock?.destroy();
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(this.sockPath);
      } catch {}
    }
    this.state = {
      pause: true,
      pos: 0,
      duration: 0,
      buffering: false,
      ended: false,
    };
    this.emit("close");
  }
}
