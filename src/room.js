import Hyperswarm from "hyperswarm";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";

export class Room extends EventEmitter {
  constructor() {
    super();
    this.peers = new Map(); // id -> { id, name, host, ip, conn }
    this.announced = false;
    this.status = null;
  }

  static newCode() {
    const A = "abcdefghjkmnpqrstuvwxyz23456789";
    return Array.from({ length: 16 }, () => A[crypto.randomInt(A.length)]).join(
      "",
    );
  }

  async join(code, name, host = false) {
    this.name = name;
    this.host = host;
    this.swarm = new Hyperswarm();
    this.myId = this.swarm.keyPair.publicKey.toString("hex");

    const dht = this.swarm.dht;
    dht.fullyBootstrapped().then(() => {
      console.log(
        "[dht] bootstrap ok | firewalled:",
        dht.firewalled,
        "| host:",
        dht.host,
        "| port:",
        dht.port,
      );
    });
    this.swarm.on("update", () => {
      console.log(
        "[swarm] connecting:",
        this.swarm.connecting,
        "| connexions:",
        this.swarm.connections.size,
      );
    });

    const topic = crypto
      .createHash("sha256")
      .update("watchparty:" + code)
      .digest();
    this.swarm.on("connection", (conn, info) => this.#onConnection(conn, info));

    const discovery = this.swarm.join(topic, { server: true, client: true });
    this.#emitPeers();
    discovery.flushed().then(() => {
      console.log("[room] annoncée sur la DHT");
      this.announced = true;
      this.#updateStatus();
    });
  }

  #onConnection(conn, info) {
    const id = info.publicKey.toString("hex");
    const ip = conn.rawStream?.remoteHost ?? null;
    console.log("[conn] ouverte avec", id.slice(0, 8), "| ip:", ip);
    const peer = { id, name: id.slice(0, 6), host: false, ip, conn };
    this.peers.set(id, peer);

    const decoder = new StringDecoder("utf8");
    let buf = "";
    conn.on("data", (data) => {
      buf += decoder.write(data);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          this.#onMessage(peer, JSON.parse(line));
        } catch {}
      }
    });
    conn.on("error", (e) => console.log("[conn] erreur:", e.message));
    conn.on("close", () => {
      this.peers.delete(id);
      this.emit("leave", id);
      this.#emitPeers();
    });

    this.#send(peer, { t: "hello", name: this.name, host: this.host });
    this.#emitPeers();
  }

  #onMessage(peer, msg) {
    if (msg.t === "hello") {
      peer.name = String(msg.name).slice(0, 32);
      peer.host = !!msg.host;
      this.#emitPeers();
    } else if (msg.t === "chat") {
      this.emit("chat", { from: peer.name, text: String(msg.text) });
    }
    this.emit("msg", peer, msg); // pour les étapes suivantes (sync...)
  }

  #send(peer, msg) {
    peer.conn.write(JSON.stringify(msg) + "\n");
  }

  broadcast(msg) {
    for (const p of this.peers.values()) this.#send(p, msg);
  }

  sendTo(id, msg) {
    const p = this.peers.get(id);
    if (p) this.#send(p, msg);
  }

  chat(text) {
    this.broadcast({ t: "chat", text });
    this.emit("chat", { from: this.name, text });
  }

  #updateStatus() {
    const status =
      this.peers.size > 0
        ? "ready"
        : this.announced
          ? "searching"
          : "connecting";
    if (status === this.status) return;
    this.status = status;
    this.emit("status", status);
  }

  #emitPeers() {
    this.#updateStatus();
    const list = [
      { id: this.myId, name: this.name + " (moi)", host: this.host },
      ...[...this.peers.values()].map(({ id, name, host }) => ({
        id,
        name,
        host,
      })),
    ];
    this.emit("peers", list);
  }

  async leave() {
    await this.swarm?.destroy();
    this.peers.clear();
  }
}
