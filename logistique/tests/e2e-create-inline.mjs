// Desktop page: every tab opens, and places / suppliers can be created from the
// drop-down lists of the article form (no detour through the other tabs).
// Manual test against the LOCAL stack: node tests/e2e-create-inline.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, LOG, db, uid } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const admin = await adminToken();
const manager = await makeUser(admin, 'gestionnaire');
const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
try {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await p.setViewport({ width: 1280, height: 800 });
  await p.setCookie({ name: 'hub_token', value: manager.token, url: LOG, httpOnly: true });
  await p.goto(`${LOG}/stock`, { waitUntil: 'networkidle0' });

  const clickText = (sel, label) => p.evaluate((s, l) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(l));
    if (!el) throw new Error('introuvable : ' + l);
    el.click();
  }, sel, label);
  const body = () => p.evaluate(() => document.body.innerText);

  for (const tab of ['Articles', 'À commander', 'Mouvements', 'Emplacements', 'Fournisseurs']) {
    await clickText('#tabs *', tab);
    await new Promise((r) => setTimeout(r, 400));
    const t = await body();
    assert.ok(!/is not a function|undefined/.test(t), `onglet ${tab} en erreur : ${t.slice(0, 200)}`);
  }
  ok('les 5 onglets s’ouvrent sans erreur');

  // New article: create the place and the supplier from the lists.
  await clickText('#tabs *', 'Articles');
  await new Promise((r) => setTimeout(r, 300));
  await clickText('button', 'Nouvel article');
  await p.waitForSelector('#nom');
  const nom = `Foret ${uid()}`;
  await p.type('#nom', nom);
  await p.type('#ref', 'REF-123');

  const empName = `Armoire ${uid()}`;
  await p.select('#empd', '__new__');
  await p.waitForSelector('.overlay[style*="1000"] #n');
  await p.type('.overlay[style*="1000"] #n', empName);
  await clickText('.overlay[style*="1000"] button', 'Créer');
  await p.waitForFunction((n) => !document.querySelector('.overlay[style*="1000"]') && [...document.querySelectorAll('#empd option')].some((o) => o.selected && o.textContent.includes(n)), {}, empName);
  ok('emplacement créé depuis la liste, déjà sélectionné');

  const fName = `Würth ${uid()}`;
  await p.select('#four', '__new__');
  await p.waitForSelector('.overlay[style*="1000"] #n');
  await p.type('.overlay[style*="1000"] #n', fName);
  await p.type('.overlay[style*="1000"] #l', 'wurth.fr/foret');
  await clickText('.overlay[style*="1000"] button', 'Créer');
  await p.waitForFunction((n) => !document.querySelector('.overlay[style*="1000"]') && [...document.querySelectorAll('#four option')].some((o) => o.selected && o.textContent.includes(n)), {}, fName);
  assert.equal(await p.$eval('#nom', (e) => e.value), nom, 'le nom saisi doit être conservé');
  assert.equal(await p.$eval('#ref', (e) => e.value), 'REF-123');
  ok('fournisseur créé depuis la liste avec son lien ; le reste du formulaire est conservé');

  const uName = `bidon ${uid()}`;
  await p.select('#unite', '__new__');
  await p.waitForSelector('.overlay[style*="1000"] #n');
  await p.type('.overlay[style*="1000"] #n', uName);
  await clickText('.overlay[style*="1000"] button', 'Créer');
  await p.waitForFunction((n) => !document.querySelector('.overlay[style*="1000"]') && [...document.querySelectorAll('#unite option')].some((o) => o.selected && o.value === n), {}, uName);
  ok('unité de stockage créée depuis la liste et sélectionnée');

  await (await p.$('#pfile')).uploadFile(path.resolve('public/logo.png'));
  await p.waitForFunction(() => document.querySelector('#ppre').style.display !== 'none' && document.querySelector('#ppre').src.startsWith('blob:'));
  ok('photo choisie dans le formulaire : aperçu affiché');

  await p.type('#init', '5');
  await clickText('#ok', 'Enregistrer');
  await p.waitForSelector('#modal-root #y', { timeout: 8000 });
  ok('article enregistré avec ces choix');
  await p.click('#modal-root #y');
  await p.waitForSelector('#fmt option');
  const opts = await p.$$eval('#fmt option', (o) => o.map((x) => x.value));
  assert.deepEqual(opts, ['a4_21', 'a4_8', 'a4_4', 'a4_2', 'a4_1', 'unit']);
  assert.equal(await p.$eval('#fmt', (e) => e.value), 'a4_8', 'taille moyenne par défaut');
  await p.select('#fmt', 'unit');
  assert.equal(await p.$eval('#depart', (e) => e.offsetParent === null), true, 'case de départ masquée pour 1 étiquette par page');
  ok('boîte étiquettes : 6 tailles, exemplaires, case de départ');
  await p.keyboard.press('Escape');
  await clickText('#tabs *', 'Articles');
  await p.waitForFunction((n) => [...document.querySelectorAll('#alist tr')].some((r) => r.innerText.includes(n) && r.querySelector('img.thumb')), {}, nom);
  await p.evaluate((n) => [...document.querySelectorAll('#alist tr')].find((r) => r.innerText.includes(n)).scrollIntoView(), nom);
  await p.waitForFunction((n) => (([...document.querySelectorAll('#alist tr')].find((r) => r.innerText.includes(n)) || {}).querySelector?.('img.thumb') || {}).naturalWidth > 0, { timeout: 8000 }, nom);
  ok('liste des articles : vignette de la photo');

  await clickText('#tabs *', 'Fournisseurs');
  await p.waitForSelector('table a', { timeout: 8000 });
  const href = await p.evaluate((n) => [...document.querySelectorAll('tr')].find((r) => r.innerText.includes(n)).querySelector('a').href, fName);
  assert.equal(href, 'https://wurth.fr/foret');
  ok('onglet Fournisseurs : lien complété en https et cliquable');

  // Rename without window.prompt.
  await clickText('#tabs *', 'Emplacements');
  await p.waitForSelector('[data-ren]', { timeout: 8000 });
  await p.evaluate((n) => [...document.querySelectorAll('tr')].find((r) => r.innerText.includes(n)).querySelector('[data-ren]').click(), empName);
  await p.waitForSelector('.overlay[style*="1000"] #t');
  await p.$eval('.overlay[style*="1000"] #t', (e) => { e.setSelectionRange(e.value.length, e.value.length); });
  await p.type('.overlay[style*="1000"] #t', ' bis');
  await clickText('.overlay[style*="1000"] button', 'Renommer');
  await p.waitForFunction((n) => document.body.innerText.includes(n + ' bis'), {}, empName);
  ok('renommer un emplacement (boîte intégrée, pas de prompt)');

  assert.deepEqual(problems, [], 'erreurs navigateur : ' + problems.join(' | '));
  ok('aucune erreur console');
} finally {
  await browser.close();
  await db.end();
}
console.log('\nCréation depuis les listes : tout est bon.');
process.exit(0);
