// Orders in a real browser: "à commander" → bons → envoyer → réceptionner (bureau puis téléphone).
// Manual test against the LOCAL stack: node tests/e2e-commandes.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, makeEmplacement, makeArticle, api, LOG, db, uid } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const admin = await adminToken();
const mgr = await makeUser(admin, 'gestionnaire');
const emp = await makeEmplacement(mgr.token, `Armoire ${uid()}`);
const four = (await api('POST', '/fournisseurs', { token: mgr.token, body: { nom: `Würth ${uid()}`, lien: 'wurth.fr' } })).data;
const art = await makeArticle(mgr.token, { nom: `Huile ${uid()}`, unite: 'L', seuil_alerte: 5, quantite_commande: 20, quantite_initiale: 2, emplacement_defaut_id: emp.id, fournisseur_id: four.id });

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
const clickText = (p, sel, label) => p.evaluate((s, l) => {
  const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(l));
  if (!el) throw new Error('introuvable : ' + l);
  el.click();
}, sel, label);
try {
  const ctx = await browser.createBrowserContext();
  const dk = await ctx.newPage();
  dk.on('pageerror', (e) => problems.push(`bureau: ${e.message}`));
  dk.on('console', (m) => { if (m.type() === 'error' && !/status of (409|400)/.test(m.text())) problems.push(`bureau: ${m.text()}`); });
  await dk.setViewport({ width: 1300, height: 900 });
  await dk.setCookie({ name: 'hub_token', value: mgr.token, url: LOG, httpOnly: true });
  await dk.goto(`${LOG}/stock`, { waitUntil: 'networkidle0' });

  await clickText(dk, '#tabs *', 'À commander');
  await dk.waitForSelector('#mk', { timeout: 8000 });
  assert.ok((await dk.evaluate(() => document.body.innerText)).includes(art.nom));
  await dk.screenshot({ path: path.join(SHOTS, 'cmd-a-commander.png') });
  await dk.click('#mk');
  await dk.waitForFunction(() => document.querySelector('.tab.on')?.textContent.startsWith('Commandes'), { timeout: 8000 });
  // Des articles sans fournisseur (autres tests) sont signalés dans une fenêtre : on la ferme.
  const info = await dk.waitForSelector('.overlay[style*="1000"] #ok', { timeout: 3000 }).catch(() => null);
  if (info) { assert.match(await dk.$eval('.overlay[style*="1000"]', (e) => e.innerText), /pas de fournisseur/); await info.click(); }
  await dk.waitForFunction((n) => document.body.innerText.includes(n), { timeout: 8000 }, four.nom);
  ok('« Créer les bons de commande » : un brouillon par fournisseur, ouvert dans l’onglet Commandes');

  await dk.evaluate((n) => [...document.querySelectorAll('tr[data-cmd]')].find((r) => r.innerText.includes(n)).click(), four.nom);
  await dk.waitForSelector('.qline');
  assert.equal(await dk.$eval('.qline', (e) => e.value), '20', 'quantité habituelle reprise');
  await dk.screenshot({ path: path.join(SHOTS, 'cmd-brouillon.png') });
  await dk.click('#send');
  await dk.waitForSelector('.overlay[style*="1000"] #ok');
  await dk.click('.overlay[style*="1000"] #ok');
  await dk.waitForSelector('#rec', { timeout: 8000 }).catch(async () => { throw new Error('pas de bouton Réceptionner : ' + (await dk.evaluate(() => document.querySelector('.modal #err')?.textContent + ' | ' + document.querySelector('.modal')?.innerText.slice(0, 300)))); });
  ok('brouillon : quantité modifiable, « Marquer comme envoyée » demande confirmation, puis « Réceptionner » apparaît');

  // The article is no longer "à commander" but "attendu".
  await dk.keyboard.press('Escape');
  const a = (await api('GET', `/articles/${art.code}`, { token: mgr.token })).data.article;
  assert.equal(a.en_commande, 20);
  assert.equal(a.a_commander, false);
  ok('l’article n’est plus « à commander » : 20 L attendus');

  // Phone: reception of part of the order.
  const pctx = await browser.createBrowserContext();
  const ph = await pctx.newPage();
  ph.on('pageerror', (e) => problems.push(`phone: ${e.message}`));
  await ph.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ph.setCookie({ name: 'lg_session', value: mgr.token, url: LOG });
  await ph.goto(`${LOG}/m/article/${art.code}`, { waitUntil: 'networkidle0' });
  const t = await ph.evaluate(() => document.body.innerText);
  assert.ok(t.includes('20 L attendus') && t.includes('Réceptionner 20'), 'la page téléphone annonce la livraison attendue');
  await ph.screenshot({ path: path.join(SHOTS, 'cmd-phone-attendu.png') });
  await clickText(ph, 'button', 'Réceptionner 20');
  await ph.waitForSelector('#qty');
  assert.equal(await ph.$eval('#qty', (e) => e.value), '20');
  await ph.$eval('#qty', (e) => { e.value = '12'; });
  await clickText(ph, '#ok', 'Valider');
  await ph.waitForSelector('.done');
  assert.match(await ph.$eval('.done', (e) => e.innerText), /Reçu : 12 L/);
  ok('téléphone : « Réceptionner » rattache l’entrée au bon (Reçu : 12 L)');
  const after = (await api('GET', `/articles/${art.code}`, { token: mgr.token })).data;
  assert.equal(after.total, 14);
  assert.equal(after.article.en_commande, 8, 'il reste 8 L attendus');

  await dk.goto(`${LOG}/stock`, { waitUntil: 'networkidle0' });
  await clickText(dk, '#tabs *', 'Commandes');
  await dk.waitForSelector('tr[data-cmd]');
  await dk.evaluate((n) => [...document.querySelectorAll('tr[data-cmd]')].find((r) => r.innerText.includes(n)).click(), four.nom);
  await dk.waitForSelector('#rec');
  assert.ok((await dk.evaluate(() => document.body.innerText)).includes('Reçue en partie'));
  await dk.click('#rec');
  await dk.waitForSelector('.rq');
  assert.equal(await dk.$eval('.rq', (e) => e.value), '8');
  await dk.screenshot({ path: path.join(SHOTS, 'cmd-reception.png') });
  await dk.click('#rok');
  await dk.waitForFunction(() => document.body.innerText.includes('Reçue') && !document.body.innerText.includes('Reçue en partie') && !document.querySelector('#rec'), { timeout: 8000 });
  assert.equal((await api('GET', `/articles/${art.code}`, { token: mgr.token })).data.total, 22);
  ok('bureau : réception du solde (8 L) → commande « Reçue », stock 22 L');
  await dk.screenshot({ path: path.join(SHOTS, 'cmd-recue.png') });
  assert.deepEqual(problems, [], 'erreurs navigateur : ' + problems.join(' | '));
  ok('aucune erreur console');
} finally {
  await browser.close();
  await db.end();
}
console.log('\nCommandes : tout est bon.');
process.exit(0);
