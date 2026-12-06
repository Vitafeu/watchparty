import { app, BrowserWindow, ipcMain, dialog } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Room } from "./room.js";
import { TorrentManager, TORRENT_PORT } from "./torrent.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_TORRENT_FILE = 5 * 1024 * 1024;

let win, room, torrents;
let currentSource = null; // dernier message { t: 'torrent', ... } (pour les arrivants tardifs)

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 700,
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
  await torrents.stop();
  torrents.clearPeers();
  currentSource = null;

  room = new Room();
  room.on("peers", (list) => send("room:peers", list));
  room.on("chat", (m) => send("room:chat", m));
  room.on("status", (s) => send("room:status", s));
  room.on("leave", (id) => torrents.removePeer(id));
  room.on("msg", (peer, m) => {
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
  await torrents.stop();
  torrents.clearPeers();
  currentSource = null;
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

app.whenReady().then(() => {
  const dir = path.join(app.getPath("downloads"), "WatchParty");
  console.log("[torrent] dossier de téléchargement:", dir);
  torrents = new TorrentManager(dir);
  torrents.on("update", (u) => send("torrent:update", u));
  torrents.on("error", (e) => send("torrent:error", e));
  createWindow();
});
app.on("window-all-closed", () => app.quit());
