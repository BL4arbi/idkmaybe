// UI end-to-end in a real browser (Edge/Chrome through puppeteer-core).
// Not part of `npm test` (needs a browser): run it by hand against the LOCAL stack.
//   npm i --no-save puppeteer-core && node tests/e2e-ui.mjs
// Env: E2E_BROWSER (path to msedge/chrome), E2E_SHOTS (folder for screenshots).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { api, adminToken, makeUser, makeEmplacement, makeArticle, LOG, db, uid } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const admin = await adminToken();
const manager = await makeUser(admin, 'gestionnaire');
const worker = await makeUser(admin, 'user');
const emp = await makeEmplacement(manager.token, `Armoire bleue ${uid()}`);
const art = await makeArticle(manager.token, { nom: `Huile de coupe ${uid()}`, unite: 'L', seuil_alerte: 3, quantite_initiale: 10, emplacement_defaut_id: emp.id });

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
const watch = (page, label) => {
  page.on('pageerror', (e) => problems.push(`${label} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 409/.test(m.text())) problems.push(`${label} console: ${m.text()}`); });
};
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const text = (page) => page.evaluate(() => document.body.innerText);
const clickText = async (page, selector, label) => {
  const ok = await page.evaluate((sel, l) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(l));
    if (el) el.click();
    return !!el;
  }, selector, label);
  assert.ok(ok, `bouton introuvable : ${label}`);
};

let step = 0;
const ok = (msg) => console.log(`✔ ${++step}. ${msg}`);

try {
  // ── Phone: scan → login → article → Prendre ─────────────
  const ctx = await browser.createBrowserContext();
  const ph = await ctx.newPage();
  watch(ph, 'phone');
  await ph.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ph.goto(`${LOG}/q/${art.code}`, { waitUntil: 'networkidle0' });
  assert.match(ph.url(), /\/m\/login\?next=%2Fm%2Farticle%2F/);
  await shot(ph, '1-login');
  await ph.type('input[name=identifier]', worker.email);
  await ph.type('input[name=password]', 'Final1234');
  await Promise.all([ph.waitForNavigation({ waitUntil: 'networkidle0' }), ph.click('#go')]);
  assert.equal(new URL(ph.url()).pathname, `/m/article/${art.code}`);
  let t = await text(ph);
  assert.ok(t.includes(art.nom) && t.includes('Prendre') && t.includes('Remettre'));
  assert.ok(!t.includes('Inventaire'), 'un utilisateur simple ne doit pas voir « Inventaire »');
  ok('QR → connexion → page de l’article (sans bouton Inventaire pour un utilisateur)');
  await shot(ph, '2-article');

  await clickText(ph, 'button', 'Prendre');
  await ph.waitForSelector('#plus');
  await ph.click('#plus'); // 1 → 1,5
  await ph.click('#plus'); // 2
  assert.equal(await ph.$eval('#qty', (e) => e.value), '2');
  await ph.type('#com', 'chantier 24-05-0339');
  await shot(ph, '3-prendre');
  await ph.click('#ok');
  await ph.waitForSelector('.done');
  t = await text(ph);
  assert.match(t, /Pris : 2 L/);
  assert.match(t, /Il en reste 8 ici/);
  await shot(ph, '4-confirmation');
  ok('Prendre 2 L → confirmation verte « il en reste 8 »');
  await ph.waitForFunction(() => location.search.includes('emp='), { timeout: 6000 });
  await ph.waitForSelector('.stockbox');
  const fiche = (await api('GET', `/articles/${art.code}`, { token: worker.token })).data;
  assert.equal(fiche.total, 8);
  assert.equal(fiche.mouvements[0].source, 'telephone');
  assert.equal(fiche.mouvements[0].commentaire, 'chantier 24-05-0339');
  ok('mouvement enregistré (source téléphone, commentaire, utilisateur)');

  // Refus sous zéro affiché clairement
  await clickText(ph, 'button', 'Prendre');
  await ph.waitForSelector('#qty');
  await ph.$eval('#qty', (e) => { e.value = '50'; });
  await ph.click('#ok');
  await ph.waitForFunction(() => document.getElementById('err')?.textContent.length > 0);
  assert.match(await ph.$eval('#err', (e) => e.textContent), /il en reste 8 L ici/);
  await shot(ph, '5-refus');
  ok('sortie de 50 sur 8 refusée avec un message clair, rien d’enregistré');

  // Recherche
  await ph.goto(`${LOG}/m`, { waitUntil: 'networkidle0' });
  await ph.type('#q', art.nom.slice(0, 12));
  await ph.waitForFunction((n) => document.body.innerText.includes(n), {}, art.nom);
  ok('recherche d’un article par nom');

  // Page emplacement (QR d'étagère)
  await ph.goto(`${LOG}/q/${emp.code}`, { waitUntil: 'networkidle0' });
  assert.ok((await text(ph)).includes(art.nom));
  await shot(ph, '6-emplacement');
  ok('QR d’emplacement → contenu de l’armoire');

  // Dark mode on the phone
  await ph.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await ph.goto(`${LOG}/m/article/${art.code}`, { waitUntil: 'networkidle0' });
  await shot(ph, '7-sombre');
  ok('mode sombre (capture)');
  await ctx.close();

  // ── Phone as gestionnaire: inventory of a location ──────
  const ctx2 = await browser.createBrowserContext();
  const pm = await ctx2.newPage();
  watch(pm, 'phone-gest');
  await pm.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await pm.goto(`${LOG}/m/login`, { waitUntil: 'networkidle0' });
  await pm.type('input[name=identifier]', manager.email);
  await pm.type('input[name=password]', 'Final1234');
  await Promise.all([pm.waitForNavigation({ waitUntil: 'networkidle0' }), pm.click('#go')]);
  await pm.goto(`${LOG}/q/${emp.code}`, { waitUntil: 'networkidle0' });
  await clickText(pm, 'button', 'Inventaire de cet emplacement');
  await pm.waitForSelector('[data-i]');
  await pm.$eval('[data-i="0"]', (e) => { e.value = '7'; });
  await clickText(pm, 'button', 'Enregistrer');
  await pm.waitForSelector('.toast');
  const inv = (await api('GET', `/articles/${art.code}`, { token: manager.token })).data;
  assert.equal(inv.total, 7);
  assert.equal(inv.mouvements[0].type, 'inventaire');
  assert.equal(inv.mouvements[0].ecart, -1);
  ok('inventaire d’emplacement au téléphone → mouvement d’ajustement (écart −1)');
  await ctx2.close();

  // ── Desktop (as shown in the Hub: cookie hub_token) ─────
  const ctx3 = await browser.createBrowserContext();
  const dk = await ctx3.newPage();
  watch(dk, 'bureau');
  await dk.setViewport({ width: 1280, height: 800 });
  await dk.setCookie({ name: 'hub_token', value: manager.token, url: LOG, httpOnly: true });
  await dk.goto(`${LOG}/stock`, { waitUntil: 'networkidle0' });
  t = await text(dk);
  assert.ok(t.includes('Articles') && t.includes(art.nom) && t.includes('Nouvel article'));
  await shot(dk, '8-bureau-liste');
  ok('page Stock du Hub : liste des articles (cookie hub_token)');

  const newName = `Gants ${uid()}`;
  await clickText(dk, 'button', 'Nouvel article');
  await dk.waitForSelector('#nom');
  await dk.type('#nom', newName);
  await dk.select('#unite', 'paire').catch(() => {});
  await dk.$eval('#unite', (e) => { e.value = 'paire'; });
  await dk.type('#seuil', '4');
  await dk.select('#empd', String(emp.id));
  await dk.type('#init', '12');
  await shot(dk, '9-bureau-nouvel-article');
  await clickText(dk, 'button', 'Enregistrer');
  await dk.waitForFunction(() => /Article C\d{5} créé/.test(document.body.innerText), { timeout: 8000 });
  const created = (await api('GET', `/articles?q=${encodeURIComponent(newName)}`, { token: manager.token })).data[0];
  assert.match(created.code, /^C\d{5}$/);
  assert.equal(created.total, 12);
  ok(`création d’un article depuis le Hub (${created.code}, stock de départ 12)`);

  await clickText(dk, 'button', 'Ouvrir la fiche');
  await dk.waitForSelector('.qr');
  await clickText(dk, 'button', 'Sortie');
  await dk.waitForSelector('#mq');
  await dk.type('#mq', '3');
  await dk.type('#mc', 'test e2e');
  await shot(dk, '10-bureau-fiche');
  await clickText(dk, 'button', 'Valider');
  await dk.waitForFunction(() => document.body.innerText.includes('9 paire'), { timeout: 8000 });
  ok('sortie depuis la fiche → stock 9 paires');

  // Alert threshold: 9 > 4; take 6 more from the API and see the badge
  await api('POST', '/mouvements', { token: manager.token, body: { article: created.code, type: 'sortie', quantite: 6, origine: emp.id } });
  await dk.keyboard.press('Escape');
  await clickText(dk, 'button', 'À commander');
  await dk.waitForFunction((n) => document.body.innerText.includes(n), {}, newName);
  await shot(dk, '11-bureau-a-commander');
  ok('sous le seuil → apparaît dans « À commander »');

  // Labels PDF from the UI (fetch + blob download)
  await clickText(dk, 'button', 'Articles');
  await dk.waitForSelector('.sel');
  await dk.click('.sel');
  await clickText(dk, 'button', 'Étiquettes QR');
  await dk.waitForSelector('#go');
  const pdfOk = await dk.evaluate(async (code) => {
    const r = await fetch(`/api/etiquettes.pdf?codes=${code}&format=a4`, { credentials: 'same-origin' });
    const b = new Uint8Array(await r.arrayBuffer());
    return r.ok && String.fromCharCode(...b.slice(0, 4)) === '%PDF';
  }, created.code);
  assert.ok(pdfOk);
  ok('étiquette QR PDF générée depuis la session du Hub');
  fs.writeFileSync(path.join(SHOTS, 'etiquettes.pdf'), (await api('GET', `/etiquettes.pdf?codes=${created.code},${art.code},${emp.code}`, { token: manager.token })).data);

  // A user without Stock access sees a clear message, not the page
  const outsider = await makeUser(admin, null);
  const ctx4 = await browser.createBrowserContext();
  const po = await ctx4.newPage();
  await po.setCookie({ name: 'hub_token', value: outsider.token, url: LOG, httpOnly: true });
  await po.goto(`${LOG}/stock`, { waitUntil: 'networkidle0' });
  assert.match(await text(po), /n’avez pas accès/);
  ok('compte sans l’app Stock : message d’accès refusé');
} finally {
  await browser.close();
  await db.end();
}

assert.deepEqual(problems, [], 'erreurs navigateur : ' + problems.join(' | '));
console.log(`\nTout est bon. Captures dans ${SHOTS}`);
