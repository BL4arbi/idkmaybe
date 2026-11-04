// Raw material in a real browser (LOCAL stack only): the manager creates a material with a new supplier on
// the fly, receives pieces, a user takes material on the phone page, asks for some, the manager handles it.
// Manual run: node tests/e2e-matiere.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, LOG, db, uid, api } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const admin = await adminToken();
const mgr = await makeUser(admin, null, { access: { matiere: 'gestionnaire' } });
const usr = await makeUser(admin, null, { access: { matiere: 'user' } });
const matNom = `Inox 304L rond Ø30 ${uid()}`;
const fourNom = `Aciers du Nord ${uid()}`;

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
const type = async (p, sel, value) => { await p.$eval(sel, (e) => { e.value = ''; }); await p.type(sel, value); };
try {
  // ── Desktop, gestionnaire ──
  const ctx = await browser.createBrowserContext();
  const dk = await ctx.newPage();
  watch(dk, 'bureau');
  await dk.setViewport({ width: 1400, height: 850 });
  await dk.setCookie({ name: 'hub_token', value: mgr.token, url: LOG, httpOnly: true });
  await dk.goto(`${LOG}/matiere`, { waitUntil: 'networkidle0' });
  await dk.waitForSelector('.tabs .tab');
  ok('page matière ouverte avec les onglets');

  await clickText(dk, '.tab', 'Matières');
  await dk.waitForSelector('#new');
  await dk.click('#new');
  await dk.waitForSelector('#no');
  await type(dk, '#no', matNom);
  await type(dk, '#nu', '304L');
  await type(dk, '#fo', 'Barre ronde');
  await type(dk, '#di', 'Ø30');
  await type(dk, '#lm', '200');
  await type(dk, '#sm', '3000');
  // supplier created without leaving the form
  await dk.select('.sf', '__new');
  await dk.waitForSelector('.overlay[style*="1000"] #n');
  await dk.type('.overlay[style*="1000"] #n', fourNom);
  await dk.type('.overlay[style*="1000"] #t', '0320000000');
  await dk.evaluate(() => document.querySelector('.overlay[style*="1000"] #ok').click());
  await dk.waitForFunction(() => !document.querySelector('.overlay[style*="1000"]'));
  assert.ok(await dk.evaluate((n) => [...document.querySelectorAll('.sf option')].some((o) => o.selected && o.textContent === n), fourNom), 'le nouveau fournisseur est sélectionné');
  await type(dk, '.sr', 'INOX-30');
  await dk.click('#ok');
  await dk.waitForFunction((n) => document.body.innerText.includes(n) && !document.querySelector('.modal'), {}, matNom);
  ok('matière créée avec un nouveau fournisseur, elle reste dans la liste');

  // receive 2 bars (stock tab)
  await clickText(dk, '.tab', 'Stock');
  await dk.waitForSelector('#rec');
  await dk.click('#rec');
  await dk.waitForSelector('#mat');
  const matId = await dk.evaluate((n) => [...document.querySelectorAll('#mat option')].find((o) => o.textContent === n).value, matNom);
  await dk.select('#mat', matId);
  await type(dk, '.lq', '3000');
  await type(dk, '.ln', '2');
  await type(dk, '.lc', 'C-4242');
  await dk.click('#ok');
  await dk.waitForSelector('.overlay[style*="1000"] #ok');   // « imprimer les étiquettes ? »
  await dk.evaluate(() => document.querySelector('.overlay[style*="1000"] #no').click());
  await dk.waitForFunction((n) => document.body.innerText.includes(n), {}, matNom);
  const codes = await dk.evaluate(() => [...document.querySelectorAll('tr[data-p]')].map((t) => t.dataset.p));
  assert.ok(codes.length >= 2);
  await dk.screenshot({ path: path.join(SHOTS, 'matiere-stock.png') });
  ok('2 barres réceptionnées avec n° de coulée');

  // ── Phone, user: scan QR → take 350 ──
  const mctx = await browser.createBrowserContext();
  const ph = await mctx.newPage();
  watch(ph, 'téléphone');
  await ph.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
  await ph.setCookie({ name: 'lg_session', value: usr.token, url: LOG, httpOnly: true });
  const bars = (await api('GET', '/matiere/pieces?q=' + encodeURIComponent('C-4242'), { token: usr.token })).data.filter((p) => p.matiere_nom === matNom);
  assert.equal(bars.length, 2);
  await ph.goto(`${LOG}/q/${bars[0].code}`, { waitUntil: 'networkidle0' });
  await ph.waitForSelector('#take');
  assert.ok((await ph.evaluate(() => document.body.innerText)).replace(/\s/g, '').includes('3000'), 'le reste est affiché');
  await ph.click('#take');
  await ph.waitForSelector('#q');
  await ph.type('#q', '350');
  await ph.type('#aff', 'AF-99');
  await ph.click('#ok');
  await ph.waitForSelector('.done');
  await ph.screenshot({ path: path.join(SHOTS, 'matiere-phone-ok.png') });
  assert.equal((await api('GET', `/matiere/pieces/${bars[0].code}`, { token: usr.token })).data.piece.restante, 2650);
  ok('téléphone : QR → retrait de 350 mm enregistré');
  // over-withdraw refused with a clear message
  await ph.goto(`${LOG}/m/piece/${bars[0].code}`, { waitUntil: 'networkidle0' });
  await ph.click('#take');
  await ph.waitForSelector('#q');
  await ph.type('#q', '9999');
  await ph.click('#ok');
  await ph.waitForFunction(() => document.getElementById('err').textContent.includes('Il ne reste que'));
  ok('téléphone : retrait supérieur au reste refusé avec un message clair');

  // phone: request material not in the list
  await ph.goto(`${LOG}/m/matiere?demander=1`, { waitUntil: 'networkidle0' });
  await ph.waitForSelector('#mat');
  await ph.select('#mat', '__free');
  await ph.type('#lib', 'Laiton CuZn39 plat 40x10');
  await ph.type('#q', '2');
  await ph.type('#u', 'barre');
  await ph.click('#ok');
  await ph.waitForSelector('.done');
  ok('téléphone : demande de matière hors liste envoyée');

  // ── Desktop manager: handle the request ──
  await dk.reload({ waitUntil: 'networkidle0' });
  await clickText(dk, '.tab', 'Demandes');
  await dk.waitForSelector('[data-act="valider"]');
  assert.ok((await dk.evaluate(() => document.body.innerText)).includes('Laiton CuZn39 plat 40x10'));
  await dk.click('[data-act="valider"]');
  await dk.waitForFunction(() => document.body.innerText.includes('Validée'));
  await dk.screenshot({ path: path.join(SHOTS, 'matiere-demandes.png') });
  ok('gestionnaire : la demande apparaît, il la valide');

  await clickText(dk, '.tab', 'Retraits');
  await dk.waitForFunction(() => document.body.innerText.includes('AF-99'));
  ok('onglet Retraits : qui a pris quoi, pour quelle affaire');

  await clickText(dk, '.tab', 'Fournisseurs');
  await dk.waitForFunction((f, m) => document.body.innerText.includes(f) && document.body.innerText.includes(m), {}, fourNom, matNom);
  ok('onglet Fournisseurs : contact et matières fournies');
  assert.deepEqual(problems, [], 'aucune erreur console : ' + problems.join(' | '));
  console.log(`\nOK : ${step} étapes, captures dans ${SHOTS}`);
} finally {
  await browser.close();
  await db.end();
}
