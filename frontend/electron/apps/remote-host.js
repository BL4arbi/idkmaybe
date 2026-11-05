// Web apps that run on the network (Assistant Tacquet, Stock, Parc machines,
// Véhicules…) shown in an app view. The Hub login goes along as a cookie
// (never in the address); the web app checks it with the Hub server and opens
// the person's own account, so there is no second login. Without the cookie
// (normal browser) the app shows its own login page.

const { shell } = require('electron');

// Assistant: l.boutouil's PC (Ollama + GPU); will move to AWS later: change it here.
const DEFAULT_ASSISTANT_URL = 'http://192.168.0.75:8502';
// Logistics server (stock, machines, vehicles): one server, one page per app.
const DEFAULT_LOGISTIQUE_URL = 'http://192.168.0.134:4200';
const COOKIE = 'hub_token';

async function load({ view, url, token, label, startHint, onError, log }) {
  const wc = view.webContents;
  const origin = new URL(url).origin;

  // Links open in the normal browser; the app stays in the Hub.
  wc.setWindowOpenHandler(({ url: target }) => {
    if (/^(https?|mailto):/.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, target) => {
    if (new URL(target).origin !== origin) {
      e.preventDefault();
      if (/^(https?|mailto):/.test(target)) shell.openExternal(target);
    }
  });
  wc.on('did-fail-load', (_e, code, description, failedUrl, isMainFrame) => {
    // -3 = aborted (reload, navigation replaced): not an error.
    if (!isMainFrame || code === -3 || !failedUrl.startsWith(origin)) return;
    log('warn', `${label} load ${failedUrl}: ${description} (${code})`);
    onError(`Le serveur (${origin}) ne répond pas : ${description}. ${startHint}`);
  });

  try {
    await wc.session.cookies.set({ url: origin, name: COOKIE, value: token, httpOnly: true, sameSite: 'strict' });
  } catch (err) {
    log('error', `${label} cookie: ${err.message}`);
  }
  wc.loadURL(url);
}

// Hub logout / user switch: the next person must not reuse this login.
function unload(view, url) {
  view.webContents.session.cookies.remove(new URL(url).origin, COOKIE).catch(() => {});
}

module.exports = { load, unload, DEFAULT_ASSISTANT_URL, DEFAULT_LOGISTIQUE_URL };
