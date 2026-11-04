import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, adminToken, makeUser, makeEmplacement, makeArticle, db, uid, call, LOG } from './helpers.js';
import { checkConsistency } from '../src/services/stock.js';
import { randomUUID } from 'node:crypto';

let admin, manager, worker, outsider, emp1, emp2;

before(async () => {
  admin = await adminToken();
  manager = await makeUser(admin, 'gestionnaire');
  worker = await makeUser(admin, 'user');
  outsider = await makeUser(admin, null);
  emp1 = await makeEmplacement(manager.token, 'Armoire bleue R&D');
  emp2 = await makeEmplacement(manager.token, 'Étagère 2', emp1.id);
});
after(() => db.end());

const mv = (user, body) => api('POST', '/mouvements', { token: user.token, body });
const stockOf = async (code) => (await api('GET', `/articles/${code}`, { token: worker.token })).data;

test('accès : sans jeton 401, sans l’app Stock 403, mot de passe temporaire 403', async () => {
  assert.equal((await api('GET', '/articles')).status, 401);
  assert.equal((await api('GET', '/articles', { token: 'faux' })).status, 401);
  assert.equal((await api('GET', '/articles', { token: outsider.token })).status, 403);
  const temp = await makeUser(admin, 'user', { changePassword: false });
  const r = await api('GET', '/articles', { token: temp.token });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /mot de passe/);
});

test('rôles : user ne crée ni n’édite, ni inventaire/correction ; gestionnaire oui', async () => {
  assert.equal((await api('POST', '/articles', { token: worker.token, body: { nom: 'x' } })).status, 403);
  assert.equal((await api('POST', '/emplacements', { token: worker.token, body: { nom: 'x' } })).status, 403);
  assert.equal((await api('GET', '/etiquettes.pdf?codes=C00001', { token: worker.token })).status, 403);
  const a = await makeArticle(manager.token, { quantite_initiale: 5, emplacement_defaut_id: emp1.id });
  assert.equal((await api('PATCH', `/articles/${a.id}`, { token: worker.token, body: { nom: 'pirate' } })).status, 403);
  assert.equal((await mv(worker, { article: a.code, type: 'inventaire', quantite: 1, dest: emp1.id })).status, 403);
  assert.equal((await mv(worker, { article: a.code, type: 'correction', corrige_id: 1 })).status, 403);
  assert.equal((await mv(manager, { article: a.code, type: 'inventaire', quantite: 5, dest: emp1.id })).status, 201);
});

test('création d’article : code C+5 chiffres, jamais réutilisé, stock de départ = mouvement', async () => {
  const a = await makeArticle(manager.token, { nom: 'Huile de coupe 5 L', unite: 'L', seuil_alerte: 10, quantite_initiale: 20, emplacement_defaut_id: emp2.id });
  assert.match(a.code, /^C\d{5}$/);
  const b = await makeArticle(manager.token);
  assert.ok(Number(b.code.slice(1)) > Number(a.code.slice(1)));
  const fiche = await stockOf(a.code);
  assert.equal(fiche.total, 20);
  assert.equal(fiche.par_emplacement[0].chemin, 'Armoire bleue R&D > Étagère 2');
  assert.equal(fiche.mouvements.length, 1);
  assert.equal(fiche.mouvements[0].commentaire, 'Stock initial');
  assert.equal(fiche.article.a_commander, false);
  assert.equal((await api('POST', '/articles', { token: manager.token, body: { nom: '' } })).status, 400);
  assert.equal((await api('POST', '/articles', { token: manager.token, body: { nom: 'x', quantite_initiale: 3 } })).status, 400); // sans emplacement
});

test('entrée, sortie, transfert, refus sous zéro avec message clair', async () => {
  const a = await makeArticle(manager.token, { unite: 'L' });
  assert.equal((await mv(worker, { article: a.code, type: 'entree', quantite: 10, dest: emp1.id })).status, 201);
  assert.equal((await mv(worker, { article: a.code, type: 'sortie', quantite: 2.5, origine: emp1.id })).data.total, 7.5);
  const t = await mv(worker, { article: a.code, type: 'transfert', quantite: 3, origine: emp1.id, dest: emp2.id });
  assert.equal(t.data.par_emplacement.length, 2);
  const refus = await mv(worker, { article: a.code, type: 'sortie', quantite: 4.6, origine: emp1.id });
  assert.equal(refus.status, 409);
  assert.match(refus.data.error, /il en reste 4.5 L ici/);
  assert.equal((await stockOf(a.code)).total, 7.5); // refus = rien d’enregistré
  assert.equal((await stockOf(a.code)).mouvements.length, 3);
  // origine non précisée : le seul endroit où il y en a
  const solo = await makeArticle(manager.token);
  await mv(worker, { article: solo.code, type: 'entree', quantite: 4, dest: emp2.id });
  assert.equal((await mv(worker, { article: solo.code, type: 'sortie', quantite: 1 })).data.total, 3);
});

test('validation : quantités invalides, emplacement inconnu, article inconnu', async () => {
  const a = await makeArticle(manager.token);
  for (const q of [0, -1, 'abc', 1.0001, null]) {
    assert.equal((await mv(worker, { article: a.code, type: 'entree', quantite: q, dest: emp1.id })).status, 400, `q=${q}`);
  }
  assert.equal((await mv(worker, { article: a.code, type: 'entree', quantite: 1, dest: 999999 })).status, 400);
  assert.equal((await mv(worker, { article: 'C99999', type: 'entree', quantite: 1, dest: emp1.id })).status, 404);
  assert.equal((await mv(worker, { article: a.code, type: 'vol', quantite: 1 })).status, 400);
  assert.equal((await mv(worker, { article: a.code, type: 'transfert', quantite: 1, origine: emp1.id, dest: emp1.id })).status, 400);
  assert.equal((await mv(worker, { article: a.code, type: 'entree', quantite: '1,5', dest: emp1.id })).data.total, 1.5); // virgule française
});

test('inventaire : mouvement d’ajustement avec écart, visible comme tel', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 10, emplacement_defaut_id: emp1.id });
  const r = await mv(manager, { article: a.code, type: 'inventaire', quantite: 7, dest: emp1.id, commentaire: 'inventaire fin de semaine' });
  assert.equal(r.status, 201);
  assert.equal(r.data.mouvement.ecart, -3);
  assert.equal(r.data.total, 7);
  const zero = await mv(manager, { article: a.code, type: 'inventaire', quantite: 0, dest: emp1.id });
  assert.equal(zero.data.mouvement.ecart, -7);
  assert.equal(zero.data.total, 0);
});

test('correction : mouvement inverse, une seule fois, jamais d’effacement', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 10, emplacement_defaut_id: emp1.id });
  const s = await mv(worker, { article: a.code, type: 'sortie', quantite: 4, origine: emp1.id });
  const c = await mv(manager, { type: 'correction', corrige_id: s.data.mouvement.id, commentaire: 'erreur de saisie' });
  assert.equal(c.status, 201);
  assert.equal(c.data.total, 10);
  assert.equal((await mv(manager, { type: 'correction', corrige_id: s.data.mouvement.id })).status, 409);
  assert.equal((await mv(manager, { type: 'correction', corrige_id: c.data.mouvement.id })).status, 400);
  const fiche = await stockOf(a.code);
  assert.equal(fiche.mouvements.length, 3);
  assert.equal(fiche.mouvements.find((m) => m.id === s.data.mouvement.id).corrige_par_id, c.data.mouvement.id);
  // corriger une entrée déjà consommée est refusé
  const e = await mv(worker, { article: a.code, type: 'entree', quantite: 5, dest: emp2.id });
  await mv(worker, { article: a.code, type: 'transfert', quantite: 5, origine: emp2.id, dest: emp1.id });
  assert.equal((await mv(manager, { type: 'correction', corrige_id: e.data.mouvement.id })).status, 409);
});

test('double envoi (client_id) = un seul mouvement', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 10, emplacement_defaut_id: emp1.id });
  const body = { article: a.code, type: 'sortie', quantite: 1, origine: emp1.id, client_id: randomUUID(), source: 'telephone' };
  const [r1, r2, r3] = await Promise.all([mv(worker, body), mv(worker, body), mv(worker, body)]);
  assert.deepEqual([r1, r2, r3].map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set([r1, r2, r3].map((r) => r.data.mouvement.id)).size, 1);
  const fiche = await stockOf(a.code);
  assert.equal(fiche.total, 9);
  assert.equal(fiche.mouvements.filter((m) => m.type === 'sortie').length, 1);
  assert.equal((await mv(worker, { ...body, client_id: 'pas-un-uuid' })).status, 400);
});

test('15 personnes sortent le même article en même temps : stock juste, jamais négatif', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 10, emplacement_defaut_id: emp1.id });
  const results = await Promise.all(Array.from({ length: 15 }, () =>
    mv(worker, { article: a.code, type: 'sortie', quantite: 1, origine: emp1.id, client_id: randomUUID() })));
  const ok = results.filter((r) => r.status === 201).length;
  const refus = results.filter((r) => r.status === 409).length;
  assert.equal(ok, 10);
  assert.equal(refus, 5);
  const fiche = await stockOf(a.code);
  assert.equal(fiche.total, 0);
  assert.equal(fiche.mouvements.filter((m) => m.type === 'sortie').length, 10);
});

test('transferts croisés simultanés : pas de blocage, total conservé', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 50, emplacement_defaut_id: emp1.id });
  await mv(worker, { article: a.code, type: 'transfert', quantite: 25, origine: emp1.id, dest: emp2.id });
  const jobs = [];
  for (let i = 0; i < 10; i++) {
    jobs.push(mv(worker, { article: a.code, type: 'transfert', quantite: 1, origine: emp1.id, dest: emp2.id }));
    jobs.push(mv(worker, { article: a.code, type: 'transfert', quantite: 1, origine: emp2.id, dest: emp1.id }));
  }
  assert.ok((await Promise.all(jobs)).every((r) => r.status === 201));
  assert.equal((await stockOf(a.code)).total, 50);
});

test('seuil d’alerte : à commander, groupé par fournisseur', async () => {
  const f = (await api('POST', '/fournisseurs', { token: manager.token, body: { nom: `Fournisseur ${uid()}`, email: 'a@b.fr' } })).data;
  const a = await makeArticle(manager.token, { seuil_alerte: 5, quantite_commande: 20, fournisseur_id: f.id, quantite_initiale: 6, emplacement_defaut_id: emp1.id });
  const liste = async () => (await api('GET', '/a-commander', { token: worker.token })).data;
  const present = async () => (await liste()).groupes.find((g) => g.fournisseur_id === f.id)?.articles.some((x) => x.code === a.code);
  assert.equal(await present(), undefined);
  await mv(worker, { article: a.code, type: 'sortie', quantite: 1, origine: emp1.id });
  assert.equal(await present(), true);
  const g = (await liste()).groupes.find((x) => x.fournisseur_id === f.id);
  assert.equal(g.fournisseur, f.nom);
  assert.equal(g.articles[0].quantite_commande, 20);
  const filtre = await api('GET', '/articles?a_commander=1', { token: worker.token });
  assert.ok(filtre.data.some((x) => x.code === a.code && x.a_commander));
  await mv(worker, { article: a.code, type: 'entree', quantite: 20, dest: emp1.id }); // réception
  assert.equal(await present(), undefined);
});

test('recherche, filtre par emplacement (avec sous-emplacements), désactivation', async () => {
  const mot = uid();
  const a = await makeArticle(manager.token, { nom: `Disque ${mot}`, quantite_initiale: 3, emplacement_defaut_id: emp2.id });
  assert.equal((await api('GET', `/articles?q=${mot}`, { token: worker.token })).data.length, 1);
  assert.equal((await api('GET', `/articles?q=${a.code}`, { token: worker.token })).data.length, 1);
  const parent = (await api('GET', `/articles?q=${mot}&emplacement=${emp1.id}`, { token: worker.token })).data;
  assert.equal(parent.length, 1); // emp2 est dans emp1
  assert.equal((await api('GET', `/articles?q=${mot}&emplacement=${emp2.id}`, { token: worker.token })).data.length, 1);
  const ailleurs = await makeEmplacement(manager.token);
  assert.equal((await api('GET', `/articles?q=${mot}&emplacement=${ailleurs.id}`, { token: worker.token })).data.length, 0);
  // désactiver : plus dans la liste, plus de mouvement, historique gardé
  await api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { actif: false } });
  assert.equal((await api('GET', `/articles?q=${mot}`, { token: worker.token })).data.length, 0);
  assert.equal((await mv(worker, { article: a.code, type: 'sortie', quantite: 1, origine: emp2.id })).status, 400);
  assert.equal((await stockOf(a.code)).mouvements.length, 1);
});

test('emplacements : pas de boucle dans l’arborescence, page emplacement', async () => {
  const a = await makeEmplacement(manager.token, 'A');
  const b = await makeEmplacement(manager.token, 'B', a.id);
  assert.equal((await api('PATCH', `/emplacements/${a.id}`, { token: manager.token, body: { parent_id: b.id } })).status, 400);
  assert.equal((await api('PATCH', `/emplacements/${a.id}`, { token: manager.token, body: { parent_id: a.id } })).status, 400);
  const art = await makeArticle(manager.token, { quantite_initiale: 2, emplacement_defaut_id: b.id });
  const page = (await api('GET', `/emplacements/${b.code}`, { token: worker.token })).data;
  assert.equal(page.emplacement.chemin, 'A > B');
  assert.deepEqual(page.contenu.map((c) => c.code), [art.code]);
  assert.equal((await api('GET', '/emplacements/E99999', { token: worker.token })).status, 404);
});

test('QR : /q/<CODE> redirige, étiquettes PDF, image QR', async () => {
  const a = await makeArticle(manager.token, { nom: 'Gants taille 9' });
  const r = await call(LOG, 'GET', `/q/${a.code}`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/m/article/${a.code}`);
  assert.equal((await call(LOG, 'GET', `/q/${emp1.code}`)).headers.get('location'), `/m/emplacement/${emp1.code}`);
  assert.equal((await call(LOG, 'GET', '/q/X1')).status, 404);
  // page protégée : sans connexion → login
  const page = await call(LOG, 'GET', `/m/article/${a.code}`);
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/m\/login\?next=/);
  const pdf = await api('GET', `/etiquettes.pdf?codes=${a.code},${emp1.code}`, { token: manager.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  assert.equal((await api('GET', '/etiquettes.pdf?codes=zzz', { token: manager.token })).status, 400);
  const unit = await api('GET', `/etiquettes.pdf?codes=${a.code}&format=unit`, { token: manager.token });
  assert.equal(unit.data.subarray(0, 4).toString(), '%PDF');
  const png = await api('GET', `/qr/${a.code}.png`, { token: worker.token });
  assert.equal(png.data.subarray(1, 4).toString(), 'PNG');
});

test('connexion téléphone : relais du Hub, cookie 30 jours, accès sans l’app refusé', async () => {
  const bad = await call(LOG, 'POST', '/m/login', { body: { identifier: worker.email, password: 'mauvais' } });
  assert.equal(bad.status, 401);
  const nope = await call(LOG, 'POST', '/m/login', { body: { identifier: outsider.email, password: 'Final1234' } });
  assert.equal(nope.status, 403);
  const ok = await call(LOG, 'POST', '/m/login', { body: { identifier: worker.email, password: 'Final1234' } });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /lg_session=.*Max-Age=2592000.*HttpOnly/);
  const session = cookie.split(';')[0];
  const a = await makeArticle(manager.token);
  const page = await call(LOG, 'GET', `/m/article/${a.code}`, { headers: { Cookie: session } });
  assert.equal(page.status, 200);
  const viaApi = await call(LOG, 'GET', '/api/me', { headers: { Cookie: session } });
  assert.equal(viaApi.data.user.role, 'user');
  // cookie posé par le Hub dans la vue Electron
  const hubCookie = await call(LOG, 'GET', '/api/me', { headers: { Cookie: `hub_token=${worker.token}` } });
  assert.equal(hubCookie.status, 200);
});

test('import / export Excel', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Consommables');
  const tag = uid();
  ws.addRow(['Désignation', 'Unité', 'Fournisseur', 'Seuil', 'Emplacement', 'Quantité']);
  ws.addRow([`Foret ${tag}`, 'pièce', `Four ${tag}`, 5, `Atelier ${tag} > Armoire bleue`, 12]);
  ws.addRow([`Lingettes ${tag}`, 'boîte', '', 2, `Atelier ${tag} > Armoire bleue`, 4]);
  ws.addRow([`Foret ${tag}`, 'pièce', '', 1, '', 1]); // doublon : ignoré
  ws.addRow(['Mauvais', 'pièce', '', 'x', '', '']);   // seuil invalide : erreur ligne 5
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const r = await api('POST', '/import', { token: manager.token, raw: buf, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.crees, r.data.ignores, r.data.erreurs.length], [2, 1, 1]);
  assert.equal(r.data.erreurs[0].ligne, 5);
  const liste = (await api('GET', `/articles?q=${tag}`, { token: worker.token })).data;
  assert.equal(liste.length, 2);
  assert.equal(liste.find((x) => x.nom.startsWith('Foret')).total, 12);
  assert.equal((await api('POST', '/import', { token: worker.token, raw: buf, headers: { 'Content-Type': 'application/octet-stream' } })).status, 403);
  assert.equal((await api('POST', '/import', { token: manager.token, raw: Buffer.from('pas excel'), headers: { 'Content-Type': 'text/plain' } })).status, 400);
  const x = await api('GET', '/export.xlsx', { token: worker.token });
  assert.equal(x.status, 200);
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(x.data);
  assert.deepEqual(back.worksheets.map((s) => s.name), ['Articles', 'Par emplacement', 'Mouvements']);
});

test('photo : seul le gestionnaire envoie, tout le monde lit', async () => {
  const a = await makeArticle(manager.token);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await api('POST', `/articles/${a.id}/photo`, { token: worker.token, raw: png, headers: { 'Content-Type': 'image/png' } })).status, 403);
  assert.equal((await api('POST', `/articles/${a.id}/photo`, { token: manager.token, raw: Buffer.from('x'), headers: { 'Content-Type': 'text/html' } })).status, 400);
  assert.equal((await api('POST', `/articles/${a.id}/photo`, { token: manager.token, raw: png, headers: { 'Content-Type': 'image/png' } })).status, 200);
  const got = await api('GET', `/articles/${a.code}/photo`, { token: worker.token });
  assert.equal(got.status, 200);
  assert.equal(got.data.length, png.length);
});

test('journal : filtre par article, date, utilisateur', async () => {
  const a = await makeArticle(manager.token, { quantite_initiale: 5, emplacement_defaut_id: emp1.id });
  await mv(worker, { article: a.code, type: 'sortie', quantite: 1, origine: emp1.id, commentaire: 'chantier 24-05-0339' });
  const r = (await api('GET', `/mouvements?article=${a.code}`, { token: worker.token })).data;
  assert.equal(r.length, 2);
  assert.equal(r[0].commentaire, 'chantier 24-05-0339');
  assert.equal(r[0].created_by_id, worker.id);
  assert.equal((await api('GET', `/mouvements?article=${a.code}&depuis=2999-01-01`, { token: worker.token })).data.length, 0);
  assert.equal((await api('GET', `/mouvements?article=${a.code}&utilisateur=${encodeURIComponent(worker.nom)}`, { token: worker.token })).data.length, 1);
  assert.equal((await api('GET', '/mouvements?depuis=n-importe-quoi', { token: worker.token })).status, 400);
  const mine = (await api('GET', '/mes-articles', { token: worker.token })).data;
  assert.ok(mine.some((x) => x.code === a.code));
});

test('cohérence : le stock recalculé depuis le journal = stock_actuel (toute la base de test)', async () => {
  const diffs = await checkConsistency(db);
  assert.deepEqual(diffs, []);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM stock_actuel WHERE quantite < 0');
  assert.equal(rows[0].n, 0);
});

test('modifications simultanées : la deuxième est refusée (409) et dit qui a modifié ; rien n’est écrasé', async () => {
  const m2 = await makeUser(admin, 'gestionnaire');
  const a = await makeArticle(manager.token, { nom: `Vis ${uid()}`, seuil_alerte: 2 });
  const v = a.version;
  assert.equal(v, 1);
  // Les deux ouvrent la fiche (version 1) et enregistrent en même temps.
  const [r1, r2] = await Promise.all([
    api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { seuil_alerte: '5', version: v } }),
    api('PATCH', `/articles/${a.id}`, { token: m2.token, body: { seuil_alerte: '9', version: v } }),
  ]);
  const codes = [r1.status, r2.status].sort();
  assert.deepEqual(codes, [200, 409]);
  const loser = r1.status === 409 ? r1 : r2;
  const winner = r1.status === 200 ? manager : m2;
  assert.match(loser.data.error, new RegExp(winner.nom));
  const fiche = (await api('GET', `/articles/${a.code}`, { token: worker.token })).data.article;
  assert.equal(fiche.version, 2);
  assert.equal(fiche.updated_by_nom, winner.nom);
  // Avec la bonne version, la modification passe.
  const ok = await api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { seuil_alerte: '7', version: 2 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 3);
});

test('historique des fiches : qui, quand, avant → après (articles, fournisseurs, emplacements)', async () => {
  const a = await makeArticle(manager.token, { nom: `Colle ${uid()}`, unite: 'L' });
  const f = (await api('POST', '/fournisseurs', { token: manager.token, body: { nom: `Bricorama ${uid()}` } })).data;
  await api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { nom: 'Colle forte', fournisseur_id: f.id, version: 1 } });
  // Aucun changement réel : pas de version ni d'historique en plus.
  const same = await api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { nom: 'Colle forte', version: 2 } });
  assert.equal(same.data.version, 2);
  const h = (await api('GET', `/historique/article/${a.id}`, { token: worker.token })).data;
  assert.equal(h.length, 2);
  assert.equal(h[0].action, 'modification');
  assert.equal(h[0].user_nom, manager.nom);
  assert.equal(h[0].changements.nom.de, a.nom);
  assert.equal(h[0].changements.nom.vers, 'Colle forte');
  assert.equal(h[0].changements.fournisseur_id.vers, f.nom);
  assert.equal(h[1].action, 'creation');
  // Fournisseur : lien, version et conflit.
  const pf = await api('PATCH', `/fournisseurs/${f.id}`, { token: manager.token, body: { lien: 'exemple.fr', version: 1 } });
  assert.equal(pf.data.lien, 'https://exemple.fr/');
  assert.equal((await api('PATCH', `/fournisseurs/${f.id}`, { token: manager.token, body: { lien: 'x.fr', version: 1 } })).status, 409);
  assert.equal((await api('PATCH', `/fournisseurs/${f.id}`, { token: manager.token, body: { lien: 'javascript:alert(1)' } })).status, 400);
  // Emplacement : renommer deux fois avec la même version → conflit.
  const e = await makeEmplacement(manager.token, `Rayon ${uid()}`);
  assert.equal((await api('PATCH', `/emplacements/${e.id}`, { token: manager.token, body: { nom: 'Rayon A', version: 1 } })).status, 200);
  assert.equal((await api('PATCH', `/emplacements/${e.id}`, { token: manager.token, body: { nom: 'Rayon B', version: 1 } })).status, 409);
  const he = (await api('GET', `/historique/emplacement/${e.id}`, { token: worker.token })).data;
  assert.equal(he[0].changements.nom.vers, 'Rayon A');
  assert.equal((await api('GET', `/historique/article/${a.id}`, { token: outsider.token })).status, 403);
});

test('unités de stockage : liste commune, création, pas de doublon de casse, import/édition les ajoutent', async () => {
  const base = (await api('GET', '/unites', { token: worker.token })).data.map((u) => u.nom);
  for (const n of ['pièce', 'lot', 'carton', 'palette']) assert.ok(base.includes(n), `unité par défaut manquante : ${n}`);
  assert.equal((await api('POST', '/unites', { token: worker.token, body: { nom: 'x' } })).status, 403);
  const nom = `bidon ${uid()}`;
  const c1 = await api('POST', '/unites', { token: manager.token, body: { nom } });
  assert.equal(c1.status, 201);
  const c2 = await api('POST', '/unites', { token: manager.token, body: { nom: nom.toUpperCase() } });
  assert.equal(c2.data.id, c1.data.id, 'même unité, casse différente : pas de doublon');
  assert.equal(c2.data.nom, nom);
  assert.equal((await api('POST', '/unites', { token: manager.token, body: { nom: '' } })).status, 400);
  // Un article avec une unité nouvelle l'ajoute à la liste ; une modification aussi.
  const neuf = `fût ${uid()}`;
  const a = await makeArticle(manager.token, { unite: neuf });
  assert.equal(a.unite, neuf);
  const autre = `sac ${uid()}`;
  const p = await api('PATCH', `/articles/${a.id}`, { token: manager.token, body: { unite: autre.toUpperCase(), version: a.version } });
  assert.equal(p.status, 200);
  const after = (await api('GET', '/unites', { token: worker.token })).data.map((u) => u.nom);
  assert.ok(after.includes(neuf));
  assert.ok(after.some((n) => n.toLowerCase() === autre));
});

test('étiquettes : plusieurs tailles, exemplaires, case de départ, formats invalides refusés', async () => {
  const a = await makeArticle(manager.token, { nom: `Etiq ${uid()}` });
  const get = (qs) => api('GET', `/etiquettes.pdf?codes=${a.code}&${qs}`, { token: manager.token });
  const f = (await api('GET', '/etiquettes/formats', { token: worker.token })).data;
  assert.deepEqual(f.map((x) => x.key), ['a4_21', 'a4_8', 'a4_4', 'a4_2', 'a4_1', 'unit']);
  for (const key of f.map((x) => x.key)) {
    const r = await get(`format=${key}&copies=3`);
    assert.equal(r.status, 200, key);
    assert.match(r.headers?.get?.('content-type') || 'application/pdf', /pdf/);
  }
  assert.equal((await get('format=a4')).status, 200, 'ancien nom conservé');
  assert.equal((await get('format=nimporte')).status, 400);
  assert.equal((await get('format=a4_8&depart=9')).status, 400);
  assert.equal((await get('format=a4_8&depart=8&copies=2&traits=1')).status, 200);
  assert.equal((await get('copies=0')).status, 400);
  assert.equal((await get('copies=51')).status, 400);
  assert.equal((await api('GET', `/etiquettes.pdf?codes=${a.code}`, { token: worker.token })).status, 403);
});
