import { app, BrowserWindow, dialog } from "electron";
import { join } from "node:path";
import { startEmberServer } from "../server.js";

const port = Number(process.env.PORT || 4173);
const appUrl = `http://127.0.0.1:${port}/`;
const hasSingleInstance = app.requestSingleInstanceLock();

if (app.isPackaged) process.env.NODE_ENV = "production";

if (!hasSingleInstance) {
  app.quit();
} else {
  let mainWindow;
  let localServer;

  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  async function ensureEmberServer() {
    process.env.EMBER_DATA_DIR ||= join(app.getPath("userData"), "data");
    try {
      localServer = await startEmberServer(port);
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;

      const response = await fetch(appUrl);
      const html = await response.text();
      if (!response.ok || !html.includes("<title>Ember — Browser</title>")) {
        throw new Error(`Port ${port} is already used by another app.`);
      }
    }
  }

  async function openWindow() {
    await ensureEmberServer();
    mainWindow = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 800,
      minHeight: 600,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: "#100d0d",
      title: "Ember",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    mainWindow.once("ready-to-show", () => {
      mainWindow.maximize();
      mainWindow.show();
    });
    mainWindow.on("closed", () => {
      mainWindow = undefined;
    });
    await mainWindow.loadURL(appUrl);
  }

  app.whenReady().then(openWindow).catch((error) => {
    dialog.showErrorBox("Unable to start Ember", error.message);
    app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });

  app.on("before-quit", () => {
    localServer?.chatService.close();
    localServer?.close();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
