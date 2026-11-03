// The real Hub (Electron) driven through the debugging port: login -> Stock tile ->
// the logistics page is shown inside the Hub with the Hub's login (cookie), then logout.
// Manual test against the LOCAL stack (never the server). Needs puppeteer-core:
//   npm i --no-save puppeteer-core && node tests/e2e-hub.mjs
// The test account only has the Stock app: the Hub preloads every app of an account,
// and QHSE would open its (production) database connection.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, makeEmplacement, makeArticle, uid, db, LOG, HUB } from './helpers.js';

const frontend = path.resolve(import.meta.dirname, '..', '..', 'frontend');
const electron = createRequire(path.join(frontend, 'package.json'))('electron');
const shots = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(shots, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-e2e-'));
const PORT = 9333;

const admin = await adminToken();
const user = await makeUser(admin, 'gestionnaire');
const emp = await makeEmplacement(user.token, `Armoire ${uid()}`);
const art = await makeArticle(user.token, { nom: `Disque ${uid()}`, quantite_initiale: 4, emplacement_defaut_id: emp.id });

// ELECTRON_RUN_AS_NODE (set by VS Code) would make Electron behave as plain Node.
const env = { ...process.env, HUB_USER_DATA: userData, HUB_SERVER_URL: HUB, HUB_LOGISTIQUE_URL: LOG };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
  cwd: frontend,
  env,
  stdio: 'ignore',
});
const stop = () => { try { child.kill(); } catch { /* already gone */ } };
process.on('exit', stop);

let browser;
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
try {
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null }).catch(() => null);
  }
  assert.ok(browser, 'Le Hub ne démarre pas');
  const hubPage = async () => {
    for (let i = 0; i < 40; i++) {
      const p = (await browser.pages()).find((x) => x.url().includes('renderer/index.html'));
      if (p) return p;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('Fenêtre du Hub introuvable');
  };
  const hub = await hubPage();
  await hub.waitForSelector('#login-identifier', { visible: true, timeout: 15000 });
  await hub.type('#login-identifier', user.email);
  await hub.type('#login-password', 'Final1234');
  await hub.click('#login-form button[type=submit]');
  await hub.waitForSelector('#shell:not(.hidden)', { timeout: 15000 });
  ok('connexion au Hub (serveur local)');

  // Open the Stock app from the Hub menu.
  await hub.waitForFunction(() => [...document.querySelectorAll('#sidebar *, #content *')].some((e) => e.textContent.trim() === 'Stock'), { timeout: 10000 });
  await hub.evaluate(() => {
    const el = [...document.querySelectorAll('#sidebar button, #sidebar a, #content button, #content a, #content [data-app]')]
      .find((e) => e.textContent.trim().startsWith('Stock'));
    el.click();
  });

  const stockTarget = async () => {
    for (let i = 0; i < 40; i++) {
      const t = (await browser.pages()).find((x) => x.url().startsWith(`${LOG}/stock`));
      if (t) return t;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('La vue Stock ne s’est pas chargée sur ' + LOG);
  };
  const view = await stockTarget();
  await view.waitForFunction((n) => document.body.innerText.includes(n), { timeout: 15000 }, art.nom);
  const body = await view.evaluate(() => document.body.innerText);
  assert.ok(body.includes('Articles') && body.includes('Nouvel article'), 'rôle gestionnaire non reconnu');
  assert.ok(body.includes('gestionnaire'), 'le rôle du Hub doit s’afficher');
  ok('app Stock ouverte dans le Hub, connectée automatiquement (cookie hub_token), rôle gestionnaire');
  const cookies = await view.cookies(LOG);
  assert.ok(cookies.some((c) => c.name === 'hub_token' && c.httpOnly), 'cookie hub_token manquant');
  ok('cookie hub_token httpOnly posé par le Hub');

  // The page works from inside the Hub: open the article sheet.
  await view.evaluate((code) => [...document.querySelectorAll('tr[data-code]')].find((r) => r.dataset.code === code).click(), art.code);
  await view.waitForSelector('.qr', { timeout: 8000 });
  await view.screenshot({ path: path.join(shots, 'hub-stock.png') });
  ok('fiche article ouverte dans le Hub (QR affiché)');

  // Logout from the Hub: the logistics view is closed and its cookie dropped.
  await hub.click('#user-btn');
  await hub.click('#menu-logout');
  await hub.waitForSelector('#login-identifier', { visible: true, timeout: 10000 });
  await new Promise((r) => setTimeout(r, 800));
  const still = (await browser.pages()).filter((x) => x.url().startsWith(LOG));
  assert.equal(still.length, 0, 'la vue Stock doit être fermée à la déconnexion');
  ok('déconnexion du Hub : la vue Stock est fermée (aucune session réutilisable)');
} finally {
  await browser?.disconnect();
  stop();
  await db.end();
}
console.log('\nHub + Stock : tout est bon.');
process.exit(0);
