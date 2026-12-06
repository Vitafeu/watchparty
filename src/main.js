import { app, BrowserWindow, ipcMain } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Room } from "./room.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let win, room;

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

async function start(code, name, host) {
  await room?.leave();
  room = new Room();
  room.on("peers", (list) => win.webContents.send("room:peers", list));
  room.on("chat", (m) => win.webContents.send("room:chat", m));
  room.on("status", (s) => win.webContents.send("room:status", s));
  await room.join(code, name, host);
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
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
