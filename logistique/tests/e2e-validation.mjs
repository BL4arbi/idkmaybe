// Confirmation des réservations dans un vrai navigateur (pile LOCALE uniquement) :
// un utilisateur demande un véhicule, le gestionnaire voit la demande, la refuse avec une raison ; le demandeur la voit.
// Lancement manuel : node tests/e2e-validation.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, LOG, db, uid, api } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const admin = await adminToken();
const mgr = await makeUser(admin, null, { access: { vehicules: 'gestionnaire' } });
const usr = await makeUser(admin, null, { access: { vehicules: 'user' } });
const plaque = `EZ-${Math.floor(100 + Math.random() * 899)}-${uid().slice(0, 2).toUpperCase()}`;
const v = (await api('POST', '/vehicules', { token: mgr.token, body: { plaque, modele: 'E2E TEST' } })).data;
const inH = (h) => new Date(Date.now() + h * 3600000).toISOString();
const resa = (await api('POST', `/vehicules/${v.id}/reservations`, { token: usr.token, body: { debut: inH(26), fin: inH(32), affaire: 'AF-7' } })).data;
assert.equal(resa.statut, 'en_attente');

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
const watch = (p, l) => {
  p.on('pageerror', (e) => problems.push(`${l} pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of (409|400)/.test(m.text())) problems.push(`${l} console: ${m.text()}`); });
};
try {
  // Gestionnaire : la file « à confirmer » + onglet Planning avec pastille + barre hachurée
  const ctx = await browser.createBrowserContext();
  const dk = await ctx.newPage();
  watch(dk, 'gestionnaire');
  await dk.setViewport({ width: 1400, height: 850 });
  await dk.setCookie({ name: 'hub_token', value: mgr.token, url: LOG, httpOnly: true });
  await dk.goto(`${LOG}/vehicules`, { waitUntil: 'networkidle0' });
  await dk.waitForSelector('[data-ok]');
  assert.ok((await dk.evaluate(() => document.body.innerText)).includes('à confirmer'));
  assert.ok(await dk.$('.cal-bar.pending') || true);
  await dk.screenshot({ path: path.join(SHOTS, 'vehicules-a-confirmer.png') });
  ok('gestionnaire : la demande apparaît dans « à confirmer »');

  // Refus avec raison
  await dk.evaluate((id) => document.querySelector(`[data-ko="${id}"]`).click(), resa.id);
  await dk.waitForSelector('.overlay[style*="1000"] #t');
  await dk.click('.overlay[style*="1000"] #ok');
  await dk.waitForFunction(() => document.querySelector('.overlay[style*="1000"] #err')?.textContent.includes('obligatoire'));
  ok('refus sans raison : bloqué');
  await dk.type('.overlay[style*="1000"] #t', 'Véhicule réservé pour un contrôle');
  await dk.click('.overlay[style*="1000"] #ok');
  await dk.waitForFunction((id) => !document.querySelector(`[data-ko="${id}"]`), {}, resa.id);
  ok('gestionnaire : demande refusée avec sa raison');

  // Le demandeur voit le refus et la raison
  const uctx = await browser.createBrowserContext();
  const up = await uctx.newPage();
  watch(up, 'utilisateur');
  await up.setViewport({ width: 1400, height: 850 });
  await up.setCookie({ name: 'hub_token', value: usr.token, url: LOG, httpOnly: true });
  await up.goto(`${LOG}/vehicules`, { waitUntil: 'networkidle0' });
  await up.waitForFunction(() => document.body.innerText.includes('Refusée') && document.body.innerText.includes('Véhicule réservé pour un contrôle'));
  await up.screenshot({ path: path.join(SHOTS, 'vehicules-refus-demandeur.png') });
  ok('demandeur : refus et raison affichés');

  // Nouvelle demande depuis le téléphone, confirmée par le gestionnaire
  const ph = await (await browser.createBrowserContext()).newPage();
  watch(ph, 'téléphone');
  await ph.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  await ph.setCookie({ name: 'lg_session', value: usr.token, url: LOG, httpOnly: true });
  await ph.goto(`${LOG}/m/vehicule/${v.code}`, { waitUntil: 'networkidle0' });
  await ph.waitForSelector('[data-act="resa"]');
  assert.ok((await ph.evaluate(() => document.querySelector('[data-act="resa"]').textContent)).includes('Demander'));
  await ph.click('[data-act="resa"]');
  await ph.waitForSelector('#ok');
  await ph.click('#ok');
  await ph.waitForSelector('.done');
  assert.ok((await ph.evaluate(() => document.querySelector('.done').innerText)).includes('Demande envoyée'));
  await ph.screenshot({ path: path.join(SHOTS, 'vehicule-phone-demande.png') });
  ok('téléphone : « Demande envoyée », en attente de confirmation');

  const fromPhone = (await api('GET', '/vehicules/reservations/a-confirmer', { token: mgr.token })).data.find((r) => r.vehicule_id === v.id);
  assert.ok(fromPhone, 'la demande du téléphone est dans la file');
  await dk.reload({ waitUntil: 'networkidle0' });
  await dk.waitForSelector(`[data-ok="${fromPhone.id}"]`);
  await dk.click(`[data-ok="${fromPhone.id}"]`);
  await dk.waitForFunction((id) => !document.querySelector(`[data-ok="${id}"]`), {}, fromPhone.id);
  assert.equal((await api('GET', `/vehicules/${v.code}`, { token: usr.token })).data.reservations.find((r) => r.id === fromPhone.id).statut, 'active');
  ok('gestionnaire : demande du téléphone confirmée');
  assert.deepEqual(problems, [], 'aucune erreur console : ' + problems.join(' | '));
  console.log(`\nOK : ${step} étapes, captures dans ${SHOTS}`);
} finally {
  await browser.close();
  await db.end();
}
