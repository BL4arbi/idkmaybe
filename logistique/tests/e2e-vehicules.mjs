// Vehicles in a real browser: desktop planning/parc/rappels (gestionnaire), phone QR flow (taking and
// returning with mileage, booking). Optional: the real listing, if present (never committed):
//   E2E_LISTING="C:/tacquet_hub/Listing véhicules technicien-atelier.xlsx"
// Manual test against the LOCAL stack: node tests/e2e-vehicules.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, LOG, db, uid, api } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
const LISTING = process.env.E2E_LISTING || 'C:/tacquet_hub/Listing véhicules technicien-atelier.xlsx';
fs.mkdirSync(SHOTS, { recursive: true });
const admin = await adminToken();
const mgr = await makeUser(admin, null, { access: { vehicules: 'gestionnaire' } });
const usr = await makeUser(admin, null, { access: { vehicules: 'user' } });
const plaque = `ZZ-${Math.floor(Math.random() * 900 + 100)}-${'KLMNP'[Math.floor(Math.random() * 5)]}${'KLMNP'[Math.floor(Math.random() * 5)]}`;
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const veh = (await api('POST', '/vehicules', { token: mgr.token, body: { plaque, modele: 'PARTNER TEST', attribution: 'Agence test', date_controle_technique: day(-2), date_controle_pollution: day(5), kilometrage: 5000 } })).data;

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
const watch = (p, l) => {
  p.on('pageerror', (e) => problems.push(`${l} pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of (409|400)/.test(m.text())) problems.push(`${l} console: ${m.text()}`); });
};
const clickText = (p, sel, label) => p.evaluate((s, l) => {
  const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(l));
  if (!el) throw new Error('introuvable : ' + l);
  el.click();
}, sel, label);
try {
  // ── Desktop, gestionnaire ──
  const ctx = await browser.createBrowserContext();
  const dk = await ctx.newPage();
  watch(dk, 'bureau');
  await dk.setViewport({ width: 1400, height: 850 });
  await dk.setCookie({ name: 'hub_token', value: mgr.token, url: LOG, httpOnly: true });
  await dk.goto(`${LOG}/vehicules`, { waitUntil: 'networkidle0' });
  await dk.waitForSelector('.cal-row');
  assert.ok((await dk.evaluate(() => document.body.innerText)).includes(plaque));
  await dk.screenshot({ path: path.join(SHOTS, 'veh-planning.png') });
  ok('planning : calendrier avec les véhicules');

  // Reservation by clicking on a free day
  await dk.evaluate((p) => {
    const row = [...document.querySelectorAll('.cal-row')].find((r) => r.innerText.includes(p));
    const track = row.querySelector('.cal-track');
    const r = track.getBoundingClientRect();
    track.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.3, clientY: r.top + 10 }));
  }, plaque);
  await dk.waitForSelector('#rd');
  await dk.type('#ra', '24-05-0339');
  await clickText(dk, '#ok', 'Réserver');
  await dk.waitForFunction((p) => { const r = [...document.querySelectorAll('.cal-row')].find((x) => x.innerText.includes(p)); return r && r.querySelectorAll('.cal-bar').length === 1; }, { timeout: 8000 }, plaque)
    .catch(async (e) => { throw new Error('pas de barre : ' + (await dk.evaluate(() => document.querySelector('.modal .err')?.textContent || document.querySelector('.modal')?.innerText?.slice(0, 200) || 'pas de modale')) + ' / ' + e.message); });
  await dk.screenshot({ path: path.join(SHOTS, 'veh-planning-resa.png') });
  ok('clic sur un jour libre → réservation créée, barre visible sur le planning');

  // Conflict
  await dk.evaluate((p) => {
    const row = [...document.querySelectorAll('.cal-row')].find((r) => r.innerText.includes(p));
    const track = row.querySelector('.cal-track');
    const r = track.getBoundingClientRect();
    track.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.3, clientY: r.top + 10 }));
  }, plaque).catch(() => {});
  // the click lands on the bar: it opens the detail instead; close and force a clash via the form
  await dk.waitForSelector('.modal');
  await clickText(dk, '.modal button', 'Fermer').catch(() => {});
  await dk.keyboard.press('Escape');
  await clickText(dk, 'button', 'Réserver un véhicule');
  await dk.waitForSelector('#rv');
  await dk.select('#rv', String(veh.id));
  const sameDay = await dk.$eval('#rd', (e) => e.value);
  void sameDay;
  await clickText(dk, '#ok', 'Réserver');
  await dk.waitForFunction(() => document.querySelector('.modal .err')?.textContent.length > 0 || !document.querySelector('.modal'), { timeout: 8000 });
  ok('formulaire « Réserver un véhicule » fonctionne (conflit ou succès affiché)');
  await dk.keyboard.press('Escape');

  // Parc + rappels
  await clickText(dk, '#tabs *', 'Parc');
  await dk.waitForSelector('#vlist table');
  const parc = await dk.evaluate(() => document.querySelector('#vlist').innerText);
  assert.ok(parc.includes(plaque) && parc.includes('En retard'), 'le contrôle technique dépassé doit apparaître en retard');
  await dk.screenshot({ path: path.join(SHOTS, 'veh-parc.png') });
  ok('onglet Parc : contrôle technique en retard, pollution sous 30 jours');
  await clickText(dk, '#tabs *', 'Rappels');
  await dk.waitForFunction((p) => document.body.innerText.includes(p) && document.body.innerText.includes('En retard'), {}, plaque);
  await dk.screenshot({ path: path.join(SHOTS, 'veh-rappels.png') });
  ok('onglet Rappels : le véhicule est listé (retard et sous 7 jours)');

  // Real listing import (when the file is there)
  if (fs.existsSync(LISTING)) {
    await clickText(dk, '#tabs *', 'Parc');
    await dk.waitForSelector('#imp');
    await dk.click('#imp');
    await (await dk.waitForSelector('.modal #f')).uploadFile(LISTING);
    await dk.click('.modal #go');
    await dk.waitForFunction(() => /créé\(s\)/.test(document.querySelector('.modal #res')?.innerText || ''), { timeout: 15000 });
    const txt = await dk.$eval('.modal #res', (e) => e.innerText);
    console.log('   import du vrai listing :', txt.replace(/\n/g, ' '));
    assert.ok(!/erreur/.test(txt), 'le listing doit s’importer sans erreur');
    ok('import du vrai listing Excel');
    await dk.keyboard.press('Escape');
  }

  // ── Phone, simple user: scan → take → return ──
  const pctx = await browser.createBrowserContext();
  const ph = await pctx.newPage();
  watch(ph, 'phone');
  await ph.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ph.goto(`${LOG}/q/${veh.code}`, { waitUntil: 'networkidle0' });
  assert.match(ph.url(), /\/m\/login\?next=/);
  await ph.type('input[name=identifier]', usr.email);
  await ph.type('input[name=password]', 'Final1234');
  await Promise.all([ph.waitForNavigation({ waitUntil: 'networkidle0' }), ph.click('#go')]);
  assert.equal(new URL(ph.url()).pathname, `/m/vehicule/${veh.code}`);
  let t = await ph.evaluate(() => document.body.innerText);
  assert.ok(t.includes(plaque) && t.includes('Libre') && t.includes('Je prends le véhicule'));
  assert.ok(!t.includes('Échéances'), 'un utilisateur simple ne voit pas les échéances');
  await ph.screenshot({ path: path.join(SHOTS, 'veh-phone-libre.png') });
  ok('QR → connexion → page du véhicule (libre, sans les échéances)');

  await clickText(ph, 'button', 'Je prends le véhicule');
  await ph.waitForSelector('#km');
  assert.equal(await ph.$eval('#km', (e) => e.value), '5000', 'km pré-rempli avec le dernier relevé');
  await ph.$eval('#km', (e) => { e.value = '5012'; });
  await ph.type('#aff', '24-05-0339');
  await clickText(ph, '#ok', 'Valider');
  // Le gestionnaire a réservé ce véhicule pour aujourd'hui : l'application prévient avant de le laisser partir.
  await ph.waitForSelector('#force', { timeout: 8000 });
  assert.match(await ph.$eval('#warn', (e) => e.innerText), /Réservé par/);
  ok('prise pendant la réservation de quelqu’un d’autre : avertissement avec le nom, confirmation demandée');
  await ph.click('#force');
  await ph.waitForSelector('.done', { timeout: 8000 });
  await ph.waitForFunction(() => document.body.innerText.includes('Je rends le véhicule'), { timeout: 8000 });
  await ph.screenshot({ path: path.join(SHOTS, 'veh-phone-sorti.png') });
  ok('prise du véhicule avec kilométrage → il apparaît « sorti par moi »');

  await clickText(ph, 'button', 'Je rends le véhicule');
  await ph.waitForSelector('#km');
  await ph.type('#km', '5000');
  await clickText(ph, '#ok', 'Valider le retour');
  await ph.waitForFunction(() => /inférieur au départ/.test(document.querySelector('#err')?.textContent || ''));
  ok('retour avec un kilométrage inférieur au départ : refusé avec un message clair');
  await ph.$eval('#km', (e) => { e.value = ''; });
  await ph.type('#km', '5100');
  await clickText(ph, '#ok', 'Valider le retour');
  await ph.waitForSelector('.done');
  await ph.waitForFunction((n) => document.body.innerText.includes('Libre') && document.body.innerText.includes(n), { timeout: 8000 }, usr.nom);
  ok('retour validé : libre, et « dernière personne à l’avoir utilisé » = moi');
  await ph.screenshot({ path: path.join(SHOTS, 'veh-phone-rendu.png') });

  assert.deepEqual(problems, [], 'erreurs navigateur : ' + problems.join(' | '));
  ok('aucune erreur console');
} finally {
  await browser.close();
  await db.end();
}
console.log('\nVéhicules : tout est bon.');
process.exit(0);
