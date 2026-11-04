// The real Hub (Electron): the fleet reminders (contrôle technique…) appear on the home page and on the
// "Véhicules" menu entry for the gestionnaire only; a simple user sees neither. Local stack only.
//   npm i --no-save puppeteer-core && node tests/e2e-hub-parc.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, api, LOG, HUB, db } from './helpers.js';

const frontend = path.resolve(import.meta.dirname, '..', '..', 'frontend');
const electron = createRequire(path.join(frontend, 'package.json'))('electron');
const shots = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(shots, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-e2e-'));
const PORT = 9334;

const admin = await adminToken();
const mgr = await makeUser(admin, null, { access: { vehicules: 'gestionnaire' } });
const usr = await makeUser(admin, null, { access: { vehicules: 'user' } });
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const plaque = `YY-${Math.floor(Math.random() * 900 + 100)}-KL`;
await api('POST', '/vehicules', { token: mgr.token, body: { plaque, modele: 'TEST HUB', date_controle_technique: day(-3), date_controle_pollution: day(6) } });

const env = { ...process.env, HUB_USER_DATA: userData, HUB_SERVER_URL: HUB, HUB_LOGISTIQUE_URL: LOG };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: frontend, env, stdio: 'ignore' });
const stop = () => { try { child.kill(); } catch { /* gone */ } };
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
  const login = async (hub, user) => {
    await hub.waitForSelector('#login-identifier', { visible: true, timeout: 15000 });
    await hub.evaluate(() => { document.querySelector('#login-identifier').value = ''; document.querySelector('#login-password').value = ''; });
    await hub.type('#login-identifier', user.email);
    await hub.type('#login-password', 'Final1234');
    await hub.click('#login-form button[type=submit]');
    await hub.waitForSelector('#shell:not(.hidden)', { timeout: 15000 });
  };
  const hub = await hubPage();

  await login(hub, mgr);
  await hub.waitForSelector('#parc-banner .banner', { timeout: 15000 });
  const txt = await hub.$eval('#parc-banner', (e) => e.innerText);
  assert.ok(txt.includes('Parc de véhicules') && txt.includes(plaque), 'la bannière doit citer le véhicule : ' + txt);
  assert.ok(await hub.$('.nav-item[data-page="app:vehicules"] .nav-badge'), 'pastille sur le menu Véhicules');
  await hub.screenshot({ path: path.join(shots, 'hub-home-parc.png') });
  ok('gestionnaire du parc : bannière de rappels sur l’accueil et pastille sur « Véhicules »');

  await hub.click('#parc-banner .btn');
  const view = await (async () => {
    for (let i = 0; i < 40; i++) {
      const t = (await browser.pages()).find((x) => x.url().startsWith(`${LOG}/vehicules`));
      if (t) return t;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('La vue Véhicules ne s’est pas chargée');
  })();
  await view.waitForFunction(() => document.body.innerText.includes('Planning'), { timeout: 15000 });
  ok('« Voir les rappels » ouvre l’app Véhicules dans le Hub (connexion automatique)');

  await hub.click('#user-btn');
  await hub.click('#menu-logout');
  await login(hub, usr);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await hub.$('#parc-banner .banner'), null, 'pas de bannière pour un utilisateur simple');
  assert.equal(await hub.$('.nav-badge'), null, 'pas de pastille pour un utilisateur simple');
  ok('utilisateur simple : aucun rappel (ni bannière, ni pastille)');
} finally {
  await browser?.disconnect();
  stop();
  await db.end();
}
console.log('\nHub + rappels du parc : tout est bon.');
process.exit(0);
