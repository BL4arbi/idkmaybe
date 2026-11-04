// Phone: the photo helps recognise the article. A gestionnaire adds it from the phone,
// it then shows large on the article page and as a thumbnail in the search list; a simple
// user sees it but cannot change it. Manual test against the LOCAL stack.
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { adminToken, makeUser, makeEmplacement, makeArticle, LOG, db, uid } from './helpers.js';

const BROWSER = process.env.E2E_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SHOTS = process.env.E2E_SHOTS || path.join(process.cwd(), 'e2e-shots');
const admin = await adminToken();
const manager = await makeUser(admin, 'gestionnaire');
const worker = await makeUser(admin, 'user');
const emp = await makeEmplacement(manager.token, `Armoire ${uid()}`);
const art = await makeArticle(manager.token, { nom: `Gants ${uid()}`, quantite_initiale: 3, emplacement_defaut_id: emp.id });

const browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-sandbox'] });
const problems = [];
let step = 0;
const ok = (m) => console.log(`✔ ${++step}. ${m}`);
async function phone(user) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await p.goto(`${LOG}/m/login`, { waitUntil: 'networkidle0' });
  await p.type('input[name=identifier]', user.email);
  await p.type('input[name=password]', 'Final1234');
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle0' }), p.click('#go')]);
  return p;
}
try {
  const m = await phone(manager);
  await m.goto(`${LOG}/m/article/${art.code}`, { waitUntil: 'networkidle0' });
  assert.ok((await m.evaluate(() => document.body.innerText)).includes('Ajouter une photo'));
  ok('article sans photo : le gestionnaire voit « Ajouter une photo »');
  await (await m.$('#pic')).uploadFile(path.resolve('public/logo.png'));
  await m.waitForSelector('img.photo', { timeout: 8000 });
  await m.waitForFunction(() => document.querySelector('img.photo').naturalWidth > 0);
  await m.screenshot({ path: path.join(SHOTS, 'phone-photo.png') });
  ok('photo envoyée depuis le téléphone : affichée en grand sur la fiche');

  await m.goto(`${LOG}/m`, { waitUntil: 'networkidle0' });
  await m.type('#q', art.nom);
  await m.waitForSelector('.card img.thumb', { timeout: 8000 });
  await m.waitForFunction(() => document.querySelector('.card img.thumb').naturalWidth > 0);
  await m.screenshot({ path: path.join(SHOTS, 'phone-liste-photo.png') });
  ok('liste de recherche : vignette de la photo à côté du nom');

  const w = await phone(worker);
  await w.goto(`${LOG}/m/article/${art.code}`, { waitUntil: 'networkidle0' });
  await w.waitForSelector('img.photo');
  assert.equal(await w.$('#pic'), null, 'un utilisateur simple ne peut pas changer la photo');
  ok('utilisateur simple : voit la photo, ne peut pas la modifier');
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
  await db.end();
}
console.log('\nPhoto sur téléphone : tout est bon.');
process.exit(0);
