const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, nativeImage, safeStorage, shell } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const updater = require('./updater');
const { AppManager } = require('./apps');
const trackerHost = require('./apps/tracker-host');
const remoteHost = require('./apps/remote-host');

// Where the Hub API runs. Can be overridden per PC (tests, server move)
// with a config.json in the userData folder: { "serverUrl": "http://..." }
const DEFAULT_SERVER_URL = 'http://192.168.0.134:4100';

// Windows regroupe la barre des tâches et choisit l'icône d'après cet identifiant : le même que l'installateur (appId).
if (process.platform === 'win32') app.setAppUserModelId('com.tacquet.hub');

// Tests run with their own folder so they never touch the real Hub session.
if (process.env.HUB_USER_DATA) app.setPath('userData', process.env.HUB_USER_DATA);
const userData = app.getPath('userData');
const sessionFile = path.join(userData, 'session.bin');
const logFile = path.join(userData, 'hub-log.txt');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
  } catch {
    return {};
  }
}
const config = readConfig();
const serverUrl = (process.env.HUB_SERVER_URL || config.serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
// The Tracker's own server (same override mechanism: "trackerApiUrl").
const trackerApiUrl = (process.env.HUB_TRACKER_URL || config.trackerApiUrl || trackerHost.DEFAULT_TRACKER_API).replace(/\/+$/, '');
// Web apps on the network, same mechanism: "assistantUrl" (Streamlit chat) and
// "logistiqueUrl" (one server, one page per app: stock, machines, véhicules).
const trimSlash = (u) => u.replace(/\/+$/, '');
const assistantUrl = trimSlash(process.env.HUB_ASSISTANT_URL || config.assistantUrl || remoteHost.DEFAULT_ASSISTANT_URL);
const logistiqueUrl = trimSlash(process.env.HUB_LOGISTIQUE_URL || config.logistiqueUrl || remoteHost.DEFAULT_LOGISTIQUE_URL);
const remoteUrls = {
  assistant: assistantUrl,
  stock: `${logistiqueUrl}/stock`,
  machines: `${logistiqueUrl}/machines`,
  vehicules: `${logistiqueUrl}/vehicules`,
  matiere: `${logistiqueUrl}/matiere`,
  pointage: `${logistiqueUrl}/pointage`,
  chantiers: `${logistiqueUrl}/chantiers`,
};

let mainWindow = null;
let apps = null; // AppManager, created with the window

// ── Diagnostics ──────────────────────────────────────────
// The last warnings/errors are attached to tickets so a "it crashed" report
// comes with the actual error.
const recentLogs = [];
function log(level, message) {
  const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${message}`;
  recentLogs.push(line);
  if (recentLogs.length > 100) recentLogs.shift();
  try {
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {
    // logging is best-effort
  }
}

process.on('uncaughtException', (err) => log('error', `main: ${err.stack || err}`));
process.on('unhandledRejection', (err) => log('error', `main (promise): ${err?.stack || err}`));

// ── Session (token encrypted with the Windows user account) ─
ipcMain.handle('session:get', () => {
  try {
    if (!fs.existsSync(sessionFile)) return null;
    const raw = fs.readFileSync(sessionFile);
    const json = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
});

ipcMain.handle('session:set', (_e, data) => {
  try {
    const json = JSON.stringify(data);
    fs.writeFileSync(sessionFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : json);
  } catch (err) {
    log('warn', `session save failed: ${err.message}`);
  }
});

ipcMain.handle('session:clear', () => {
  try {
    fs.rmSync(sessionFile, { force: true });
  } catch {
    // best-effort
  }
});

// Fleet reminders (contrôle technique…) for the Véhicules manager: asked from here so the page
// needs no cross-origin access. The server answers 403 to anyone who is not the fleet manager.
ipcMain.handle('logistique:alertes', async (_e, token) => {
  if (typeof token !== 'string' || !token) return null;
  try {
    const res = await fetch(`${logistiqueUrl}/api/vehicules/alertes`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
});

// What waits for this person (reservations to confirm, requests to handle, answers to their own
// requests). Read-only; the server decides what each role sees.
ipcMain.handle('logistique:notifications', async (_e, token) => {
  if (typeof token !== 'string' || !token) return null;
  try {
    const res = await fetch(`${logistiqueUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
});

ipcMain.handle('logistique:notification-vue', async (_e, token, cle) => {
  if (typeof token !== 'string' || !token || typeof cle !== 'string') return false;
  try {
    const res = await fetch(`${logistiqueUrl}/api/notifications/vu`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cle }),
      signal: AbortSignal.timeout(6000),
    });
    return res.ok;
  } catch {
    return false;
  }
});

// ── Attention : ce qui attend la personne, même fenêtre réduite ─────────────
// Tant qu'il reste du travail à traiter : compteur sur l'icône de la barre des tâches, bulle Windows
// (cliquable) à chaque nouveauté puis rappelée toutes les 20 min, clignotement tant que la fenêtre n'est pas ouverte.
const REMIND_MS = 20 * 60 * 1000;
let lastToast = 0;
let toastRef = null; // garde la bulle en vie (sinon elle peut être ramassée avant d'être cliquée)

function showHub(page) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (page) mainWindow.webContents.send('hub:go', page);
}

ipcMain.handle('hub:attention', (_e, a) => {
  if (!mainWindow || mainWindow.isDestroyed() || !a || typeof a !== 'object') return false;
  const todo = Math.max(0, Math.min(999, Number(a.todo) || 0));
  const visible = mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused();
  try {
    const icon = todo && typeof a.badge === 'string' && a.badge.startsWith('data:image/png') ? nativeImage.createFromDataURL(a.badge) : null;
    mainWindow.setOverlayIcon(icon, todo ? `${todo} à traiter` : '');
  } catch { /* overlay is cosmetic */ }
  if (!todo) { mainWindow.flashFrame(false); lastToast = 0; return true; }
  const now = Date.now();
  const due = a.fresh || now - lastToast > REMIND_MS;
  if (!visible && due && Notification.isSupported()) {
    lastToast = now;
    const n = new Notification({ title: String(a.title || 'Tacquet Hub').slice(0, 120), body: String(a.body || '').slice(0, 300), timeoutType: 'never' });
    n.on('click', () => showHub(typeof a.page === 'string' ? a.page : null));
    toastRef = n;
    n.show();
    mainWindow.flashFrame(true);
  } else if (visible) {
    mainWindow.flashFrame(false);
  }
  return true;
});

ipcMain.handle('hub:info', () => ({
  version: app.getVersion(),
  serverUrl,
}));

// Screenshot for a ticket: the app on screen if one is open, else the Hub page.
ipcMain.handle('report:capture', async (event) => {
  const view = apps?.activeView();
  const target = view ? view.webContents : event.sender;
  try {
    const image = await target.capturePage();
    return image.toDataURL();
  } catch (err) {
    // e.g. window minimised: the ticket is still sent, just without an image.
    log('warn', `screenshot: ${err.message}`);
    return null;
  }
});

// ── Apps inside the Hub ──────────────────────────────────
// The renderer tells the main process who is logged in; apps only open for
// an app present in that person's access list.
ipcMain.handle('hub:set-identity', (_e, hub) => {
  trackerSessions.reset();
  apps.setIdentity(hub);
});
ipcMain.handle('hub:clear-identity', () => {
  trackerSessions.reset();
  apps.setIdentity(null);
});
ipcMain.handle('apps:open', (_e, key) => {
  try {
    apps.open(key);
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});
ipcMain.handle('apps:preload', () => apps.preload());
ipcMain.handle('apps:show-hub', () => apps.showHub());
ipcMain.on('apps:bounds', (_e, rect) => apps.setBounds(rect));
ipcMain.on('apps:overlay', (_e, on) => apps.setOverlay(Boolean(on)));
ipcMain.handle('apps:versions', () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'apps', 'manifest.json'), 'utf8'));
  } catch {
    return {};
  }
});

const trackerSessions = trackerHost.setup({
  getHub: () => apps?.hub,
  trackerApi: trackerApiUrl,
  notify: (message) => mainWindow?.webContents.send('hub:notice', message),
  log,
});

ipcMain.handle('report:diagnostics', () => ({
  hub_version: app.getVersion(),
  electron: process.versions.electron,
  os: `${os.type()} ${os.release()} ${os.arch()}`,
  computer: os.hostname(),
  windows_user: os.userInfo().username,
  server_url: serverUrl,
  recent_logs: recentLogs.slice(-50),
}));

ipcMain.on('log', (_e, level, message) => log(level, `renderer: ${message}`));

// ── Window ───────────────────────────────────────────────
function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Tacquet Hub',
    icon: path.join(__dirname, '..', 'asset', process.platform === 'win32' ? 'icon.ico' : 'icon-256.png'),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // fenêtre réduite : les notifications continuent d'être relevées
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  win.webContents.on('console-message', (details, legacyLevel, legacyMessage) => {
    // Electron ≥ 35 passes a details object; older versions pass positional args.
    const level = details.level ?? ['info', 'info', 'warning', 'error'][legacyLevel];
    const message = details.message ?? legacyMessage;
    if (level === 'warning' || level === 'error') log(level, `renderer: ${message}`);
  });
  win.webContents.on('render-process-gone', (_e, d) => log('error', `renderer gone: ${d.reason}`));

  // Links open in the normal browser, never inside the Hub.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Icône posée explicitement (sinon `npm start` garde celle d'Electron dans la barre des tâches).
  try {
    const ico = nativeImage.createFromPath(path.join(__dirname, '..', 'asset', process.platform === 'win32' ? 'icon.ico' : 'icon-256.png'));
    if (!ico.isEmpty()) win.setIcon(ico);
  } catch { /* l'icône par défaut reste */ }

  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow = win;
  win.on('focus', () => win.flashFrame(false));
  apps = new AppManager({
    window: win,
    log,
    remoteUrls,
    // "Déconnexion" inside an app (QHSE) logs out of the Hub.
    onLogoutRequest: () => win.webContents.send('hub:logout-request'),
  });

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.key === 'F12') win.webContents.toggleDevTools();
    });
  }
  return win;
}

// Reopened while an update is being installed: say so and step aside
// (checked before the single-instance lock, which the restarted Hub needs).
if (updater.installInProgress()) {
  app.whenReady().then(async () => {
    await dialog.showMessageBox({
      type: 'info',
      title: 'Tacquet Hub',
      message: 'Mise à jour en cours d’installation',
      detail: 'Tacquet Hub va se rouvrir tout seul dans quelques secondes.',
      buttons: ['OK'],
    });
    app.quit();
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    log('info', `Tacquet Hub ${app.getVersion()} started, server ${serverUrl}`);
    createWindow();
    updater.setup({ getWindow: () => mainWindow, log });
  });

  app.on('window-all-closed', () => app.quit());
}
