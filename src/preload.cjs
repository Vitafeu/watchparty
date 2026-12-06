const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  createRoom: (name) => ipcRenderer.invoke("room:create", name),
  joinRoom: (code, name) => ipcRenderer.invoke("room:join", code, name),
  chat: (text) => ipcRenderer.invoke("room:chat", text),
  leave: () => ipcRenderer.invoke("room:leave"),
  setMagnet: (magnet) => ipcRenderer.invoke("torrent:magnet", magnet),
  pickTorrentFile: () => ipcRenderer.invoke("torrent:pickFile"),
  onPeers: (cb) => ipcRenderer.on("room:peers", (_, l) => cb(l)),
  onChat: (cb) => ipcRenderer.on("room:chat", (_, m) => cb(m)),
  onStatus: (cb) => ipcRenderer.on("room:status", (_, s) => cb(s)),
  onTorrent: (cb) => ipcRenderer.on("torrent:update", (_, u) => cb(u)),
  onTorrentError: (cb) => ipcRenderer.on("torrent:error", (_, e) => cb(e)),
});
