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
const DEV = process.env.WATCHPARTY_DEV === "1"; // active "ouvrir un fichier local"
const PHASES = new Set(["idle", "metadata", "downloading", "done"]);
const HASH_RE = /^([0-9a-f]{40}|[0-9a-f]{64})$/i;

const defaultOptions = () => ({
  guestControl: true,
  autoLaunch: true,
});

let win, room, torrents, player, sync;
let currentSource = null; // dernier message { t: 'torrent', ... } (pour les arrivants tardifs)
let readyPath = null; // chemin du fichier une fois le téléchargement terminé
let roomOptions = defaultOptions();

// --- état des téléchargements & projection de la room ---
let lastPeers = []; // dernière liste de membres envoyée par la room
const peerStates = new Map(); // id -> { ih, phase, progress }
const peerWatching = new Map(); // id -> boolean
let myState = { ih: null, phase: "idle", progress: 0 };
let myWatching = false;
let summary = { allDone: false, done: 0, total: 1, hasTorrent: false };
let lastProgSent = { at: 0, phase: null, ih: null };
let desiredNet = null; // "offline" | "room" | null
let netRunning = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 840,
    minWidth: 920,
    minHeight: 640,
    backgroundColor: "#0d0f14",
    autoHideMenuBar: true,
    title: "WatchParty",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // l'interface ne doit jamais naviguer ni ouvrir d'autre fenêtre
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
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

function validProg(m) {
  return (
    (m.ih === null || (typeof m.ih === "string" && HASH_RE.test(m.ih))) &&
    PHASES.has(m.phase) &&
    Number.isFinite(m.progress)
  );
}

function formatAddr(ip, port) {
  return ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`;
}

// ---------- options de room & statut projection ----------

// Invité sans droit de contrôle : on verrouille aussi les commandes de la fenêtre mpv
function applyLock() {
  const locked = !!room && !room.host && !roomOptions.guestControl;
  player?.setInputLocked(locked);
  sync?.setLocked(locked);
}

function pushRoomOptions() {
  send("room:options", {
    ...roomOptions,
    guestControl: !!roomOptions.guestControl,
    autoLaunch: !!roomOptions.autoLaunch,
  });
  applyLock();
}

function setWatching(val) {
  const next = !!val;
  if (next === myWatching) return;
  myWatching = next;
  room?.broadcast({ t: "watching", watching: myWatching });
  pushMembers();
}

// ---------- progression partagée ----------

function resetTransfer() {
  peerStates.clear();
  peerWatching.clear();
  lastPeers = [];
  myState = { ih: null, phase: "idle", progress: 0 };
  myWatching = false;
  roomOptions = defaultOptions();
  summary = { allDone: false, done: 0, total: 1, hasTorrent: false };
  lastProgSent = { at: 0, phase: null, ih: null };
  desiredNet = null;
  pushRoomOptions();
}

function progMsg() {
  return {
    t: "prog",
    ih: myState.ih,
    phase: myState.phase,
    progress: myState.progress,
  };
}

// au plus une fois par seconde, sauf changement de phase ou de torrent
function broadcastProgress(force = false) {
  if (!room) return;
  const t = Date.now();
  const changed =
    lastProgSent.phase !== myState.phase || lastProgSent.ih !== myState.ih;
  if (!force && !changed && t - lastProgSent.at < 1000) return;
  lastProgSent = { at: t, phase: myState.phase, ih: myState.ih };
  room.broadcast(progMsg());
}

function pushMembers() {
  if (!room) return;
  const members = lastPeers.map((p) => {
    const me = p.id === room.myId;
    const s = me ? myState : peerStates.get(p.id);
    const watching = me ? myWatching : !!peerWatching.get(p.id);
    return {
      id: p.id,
      name: me ? room.name : p.name,
      host: p.host,
      me,
      phase: s?.phase ?? "idle",
      progress: s?.progress ?? 0,
      watching,
    };
  });
  send("room:members", members);
}

function pushSummary() {
  send("room:summary", {
    ...summary,
    net: torrents.netState,
    canWatch: summary.allDone && !!readyPath,
  });
}

// Tout le monde a-t-il fini ? Si oui on coupe le réseau torrent,
// et si quelqu'un arrive après coup, on le rouvre en mode privé (room uniquement).
function evaluate() {
  if (!room) return;

  const others = lastPeers.filter((p) => p.id !== room.myId);
  const isDone = (s) => s && s.ih && s.ih === myState.ih && s.phase === "done";
  const doneCount =
    (myState.phase === "done" ? 1 : 0) +
    others.filter((p) => isDone(peerStates.get(p.id))).length;
  const total = others.length + 1;
  const allDone =
    !!currentSource && myState.phase === "done" && doneCount === total;

  summary = { allDone, done: doneCount, total, hasTorrent: !!currentSource };

  if (allDone) desiredNet = "offline";
  else if (torrents.netState === "offline" && myState.phase === "done")
    desiredNet = "room";
  else desiredNet = null;
  runNet();

  pushSummary();
}

// les opérations réseau sont sérialisées
async function runNet() {
  if (netRunning) return;
  netRunning = true;
  try {
    while (desiredNet && desiredNet !== torrents.netState) {
      const target = desiredNet;
      if (target === "offline") await torrents.closeNetwork();
      else await torrents.reopenForSeeding();
      if (torrents.netState !== target) break; // anti-boucle
    }
  } catch (e) {
    send("torrent:error", e.message);
  } finally {
    netRunning = false;
  }
}

// ---------- torrent ----------

async function applySource(msg) {
  currentSource = msg;
  readyPath = null;
  setWatching(false);
  myState = { ih: null, phase: "metadata", progress: 0 };
  broadcastProgress(true);
  pushMembers();
  evaluate();
  try {
    const source = msg.magnet ?? Buffer.from(msg.file, "base64");
    await torrents.start(source);
  } catch (e) {
    currentSource = null;
    myState = { ih: null, phase: "idle", progress: 0 };
    broadcastProgress(true);
    pushMembers();
    evaluate();
    throw e;
  }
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
  resetTransfer();

  room = new Room();
  sync = new SyncManager(room, player);
  applyLock();

  room.on("peers", (list) => {
    lastPeers = list;
    pushMembers();
    evaluate();
  });
  room.on("chat", (m) => send("room:chat", m));
  room.on("status", (s) => send("room:status", s));
  room.on("leave", (id) => {
    torrents.removePeer(id);
    peerStates.delete(id);
    peerWatching.delete(id);
  });

  // retour visuel des actions des autres membres
  sync.on("remote", ({ name, kind, pos }) => {
    send("room:chat", {
      from: "•",
      text: `${name} ${REMOTE_LABELS[kind]} (${fmtTime(pos)})`,
    });
  });

  room.on("msg", (peer, m) => {
    if (m.t === "ps") {
      // si le host interdit le contrôle des invités, on n'accepte que les commandes du host
      if (!roomOptions.guestControl && !peer.host) return;
      sync.onMessage(peer, m);
      return;
    }

    sync.onMessage(peer, m);

    if (m.t === "hello") {
      // on dit au nouvel arrivant sur quel port notre client torrent écoute
      room.sendTo(peer.id, { t: "tport", port: TORRENT_PORT });
      // on lui donne aussi notre état de téléchargement et de projection
      room.sendTo(peer.id, progMsg());
      room.sendTo(peer.id, { t: "watching", watching: myWatching });
      // et, si on est host, on lui envoie les options et le torrent en cours
      if (room.host) {
        room.sendTo(peer.id, { t: "options", options: roomOptions });
        if (currentSource) room.sendTo(peer.id, currentSource);
      }
    }

    // options de la room envoyées par le host
    if (
      m.t === "options" &&
      peer.host &&
      m.options &&
      typeof m.options === "object"
    ) {
      roomOptions = {
        guestControl: m.options.guestControl !== false,
        autoLaunch: m.options.autoLaunch !== false,
      };
      pushRoomOptions();
    }

    // état de projection d'un membre
    if (m.t === "watching" && typeof m.watching === "boolean") {
      peerWatching.set(peer.id, m.watching);
      pushMembers();
    }

    // lancement automatique déclenché par le host
    if (m.t === "launch" && peer.host) {
      if (readyPath && summary.allDone && !myWatching) {
        openTorrentForMe().catch(() => {});
      }
    }

    // le membre nous donne son port torrent : on l'ajoute comme pair
    if (m.t === "tport" && validPort(m.port) && peer.ip) {
      torrents.addPeer(peer.id, formatAddr(peer.ip, m.port));
    }

    // état de téléchargement d'un membre
    if (m.t === "prog" && validProg(m)) {
      peerStates.set(peer.id, {
        ih: m.ih,
        phase: m.phase,
        progress: Math.min(Math.max(m.progress, 0), 1),
      });
      pushMembers();
      evaluate();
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
  await applySource(msg); // si le torrent est invalide, on ne diffuse rien
  room.broadcast(msg);
}

async function openInPlayer(file) {
  try {
    await player.open(file);
  } catch (e) {
    send("player:error", e.message);
  }
}

async function openTorrentForMe() {
  if (!readyPath) return;
  if (!summary.allDone) {
    send("player:error", "Tout le monde n'a pas encore fini de télécharger.");
    return;
  }
  await openInPlayer(readyPath);
  setWatching(true);
}

function canControlPlayer() {
  return !!room?.host || !!roomOptions.guestControl;
}

// ---------- IPC ----------

ipcMain.handle("app:isDev", () => DEV);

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
ipcMain.handle("room:setOptions", (_, nextOpts) => {
  if (!room?.host || !nextOpts || typeof nextOpts !== "object")
    return roomOptions;
  roomOptions = {
    guestControl: nextOpts.guestControl !== false,
    autoLaunch: nextOpts.autoLaunch !== false,
  };
  pushRoomOptions();
  room.broadcast({ t: "options", options: roomOptions });
  return roomOptions;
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
  resetTransfer();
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
  await openTorrentForMe();
  if (room?.host && roomOptions.autoLaunch && readyPath && summary.allDone) {
    room.broadcast({ t: "launch" });
  }
});

// uniquement pour les tests (WATCHPARTY_DEV=1)
ipcMain.handle("player:openLocal", async () => {
  if (!DEV) return;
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
  setWatching(true);
});

ipcMain.handle("player:toggle", async () => {
  if (!canControlPlayer()) {
    send(
      "player:error",
      "Le host a désactivé le contrôle de lecture pour les invités.",
    );
    return;
  }
  try {
    await player.setPause(!player.state.pause);
  } catch (e) {
    send("player:error", e.message);
  }
});

ipcMain.handle("player:seekRel", async (_, delta) => {
  if (!canControlPlayer()) {
    send(
      "player:error",
      "Le host a désactivé le contrôle de lecture pour les invités.",
    );
    return;
  }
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
    myState = {
      ih: u.infoHash ?? myState.ih,
      phase: u.phase,
      progress: u.phase === "done" ? 1 : (u.progress ?? 0),
    };
    send("torrent:update", u);
    broadcastProgress(false);
    pushMembers();
    evaluate();
  });
  torrents.on("net", () => pushSummary());
  torrents.on("error", (e) => send("torrent:error", e));

  player = new MpvPlayer();
  player.on("state", (s) => send("player:state", s));
  player.on("close", () => {
    setWatching(false);
    send("player:closed");
  });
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