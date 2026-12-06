import { app, BrowserWindow, ipcMain, dialog } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Room, warmUp } from "./room.js";
import { TorrentManager, TORRENT_PORT } from "./torrent.js";
import { MpvPlayer } from "./player.js";
import { SyncManager } from "./sync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_TORRENT_FILE = 5 * 1024 * 1024;

let win, room, torrents, player, sync;
let currentSource = null; // dernier message { t: 'torrent', ... } (pour les arrivants tardifs)
let readyPath = null; // chemin du fichier une fois le téléchargement terminé

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, "index.html"));
}

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  return (
    (h ? h + ":" + String(m).padStart(2, "0") : m) +
    ":" +
    String(x).padStart(2, "0")
  );
}

const REMOTE_LABELS = {
  play: "a lancé la lecture",
  pause: "a mis pause",
  seek: "a changé la position",
};

function validSource(m) {
  if (typeof m.magnet === "string")
    return m.magnet.startsWith("magnet:?") && m.magnet.length < 4096;
  if (typeof m.file === "string") return m.file.length < 7_000_000; // base64 d'un .torrent < 5 Mo
  return false;
}

function validPort(p) {
  return Number.isInteger(p) && p > 0 && p < 65536;
}

function formatAddr(ip, port) {
  return ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`;
}

async function applySource(msg) {
  currentSource = msg;
  const source = msg.magnet ?? Buffer.from(msg.file, "base64");
  await torrents.start(source);
}

async function start(code, name, host) {
  await room?.leave();
  sync?.destroy();
  sync = null;
  await torrents.stop();
  torrents.clearPeers();
  player?.quit();
  currentSource = null;
  readyPath = null;

  room = new Room();
  sync = new SyncManager(room, player);

  room.on("peers", (list) => send("room:peers", list));
  room.on("chat", (m) => send("room:chat", m));
  room.on("status", (s) => send("room:status", s));
  room.on("leave", (id) => torrents.removePeer(id));

  // retour visuel des actions des autres membres
  sync.on("remote", ({ name, kind, pos }) => {
    send("room:chat", {
      from: "•",
      text: `${name} ${REMOTE_LABELS[kind]} (${fmtTime(pos)})`,
    });
  });

  room.on("msg", (peer, m) => {
    sync.onMessage(peer, m);

    if (m.t === "hello") {
      // on dit au nouvel arrivant sur quel port notre client torrent écoute
      room.sendTo(peer.id, { t: "tport", port: TORRENT_PORT });
      // et, si on est host, on lui envoie le torrent en cours
      if (room.host && currentSource) room.sendTo(peer.id, currentSource);
    }

    // le membre nous donne son port torrent : on l'ajoute comme pair
    if (m.t === "tport" && validPort(m.port) && peer.ip) {
      torrents.addPeer(peer.id, formatAddr(peer.ip, m.port));
    }

    // un torrent n'est accepté que s'il vient du host
    if (m.t === "torrent" && peer.host && validSource(m)) {
      applySource(m).catch((e) => send("torrent:error", e.message));
    }
  });
  await room.join(code, name, host);
}

async function shareTorrent(msg) {
  if (!room?.host || !validSource(msg)) return;
  room.broadcast(msg);
  await applySource(msg);
}

async function openInPlayer(file) {
  try {
    await player.open(file);
  } catch (e) {
    send("player:error", e.message);
  }
}

ipcMain.handle("room:create", async (_, name) => {
  const code = Room.newCode();
  await start(code, name, true);
  return code;
});
ipcMain.handle("room:join", async (_, code, name) => {
  code = code.trim().toLowerCase();
  await start(code, name, false);
  return code;
});
ipcMain.handle("room:chat", (_, text) => room?.chat(text));
ipcMain.handle("room:leave", async () => {
  await room?.leave();
  room = null;
  sync?.destroy();
  sync = null;
  await torrents.stop();
  torrents.clearPeers();
  player.quit();
  currentSource = null;
  readyPath = null;
});

ipcMain.handle("torrent:magnet", async (_, magnet) => {
  try {
    await shareTorrent({ t: "torrent", magnet: String(magnet).trim() });
  } catch (e) {
    send("torrent:error", e.message);
  }
});

ipcMain.handle("torrent:pickFile", async () => {
  if (!room?.host) return;
  const res = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [{ name: "Torrent", extensions: ["torrent"] }],
  });
  if (res.canceled || !res.filePaths[0]) return;
  try {
    const buf = await fs.readFile(res.filePaths[0]);
    if (buf.length > MAX_TORRENT_FILE)
      throw new Error("Fichier .torrent trop gros (max 5 Mo)");
    await shareTorrent({ t: "torrent", file: buf.toString("base64") });
  } catch (e) {
    send("torrent:error", e.message);
  }
});

// --- lecteur mpv ---

ipcMain.handle("player:openTorrent", async () => {
  if (readyPath) await openInPlayer(readyPath);
});

ipcMain.handle("player:openLocal", async () => {
  const res = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [
      {
        name: "Vidéo",
        extensions: ["mkv", "mp4", "avi", "mov", "webm", "m4v", "ts", "wmv"],
      },
    ],
  });
  if (res.canceled || !res.filePaths[0]) return;
  await openInPlayer(res.filePaths[0]);
});

ipcMain.handle("player:toggle", async () => {
  try {
    await player.setPause(!player.state.pause);
  } catch (e) {
    send("player:error", e.message);
  }
});

ipcMain.handle("player:seekRel", async (_, delta) => {
  try {
    await player.seekRelative(Number(delta) || 0);
  } catch (e) {
    send("player:error", e.message);
  }
});

app.whenReady().then(() => {
  warmUp();
  const dir = path.join(app.getPath("downloads"), "WatchParty");
  console.log("[torrent] dossier de téléchargement:", dir);

  torrents = new TorrentManager(dir);
  torrents.on("update", (u) => {
    readyPath = u.phase === "done" ? u.path : null;
    send("torrent:update", u);
  });
  torrents.on("error", (e) => send("torrent:error", e));

  player = new MpvPlayer();
  player.on("state", (s) => send("player:state", s));
  player.on("close", () => send("player:closed"));
  player.on("error", (e) => send("player:error", e));
  player.on("pause", (p) => console.log("[mpv] pause:", p));
  player.on("seek", () => console.log("[mpv] seek"));
  player.on("playback-restart", (pos) =>
    console.log("[mpv] position après seek:", pos),
  );

  createWindow();
});

app.on("before-quit", () => player?.quit());
app.on("window-all-closed", () => app.quit());
