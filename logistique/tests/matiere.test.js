import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { api, adminToken, makeUser, db, uid } from './helpers.js';

let admin, mgr, usr, other, outsider, emp, four;
before(async () => {
  admin = await adminToken();
  mgr = await makeUser(admin, 'gestionnaire', { access: { matiere: 'gestionnaire' } });
  usr = await makeUser(admin, 'user', { access: { matiere: 'user' } });
  other = await makeUser(admin, 'user', { access: { matiere: 'user' } });
  outsider = await makeUser(admin, 'user', { access: { stock: 'user' } });
  emp = (await api('POST', '/emplacements', { token: mgr.token, body: { nom: `Rack matière ${uid()}` } })).data;
  four = (await api('POST', '/fournisseurs', { token: mgr.token, body: { nom: `Aciers ${uid()}`, contact: 'M. Dupont', tel: '0102030405' } })).data;
});
after(() => db.end());

const newMatiere = async (extra = {}) => (await api('POST', '/matiere/matieres', { token: mgr.token, body: { nom: `Inox ${uid()}`, nuance: '304L', forme: 'rond', dimensions: 'Ø30', unite: 'mm', longueur_mini: 200, ...extra } })).data;
const newPiece = async (m, quantite = 3000, extra = {}) => (await api('POST', '/matiere/pieces', { token: mgr.token, body: { matiere_id: m.id, quantite, emplacement_id: emp.id, n_coulee: 'C123', ...extra } })).data[0];

test('catalogue : créer, doublon refusé, droits, fournisseurs par matière', async () => {
  assert.equal((await api('POST', '/matiere/matieres', { token: usr.token, body: { nom: 'x' } })).status, 403);
  assert.equal((await api('GET', '/matiere/matieres', { token: outsider.token })).status, 403, 'sans accès matière');
  const m = await newMatiere();
  assert.equal(m.unite, 'mm');
  assert.equal((await api('POST', '/matiere/matieres', { token: mgr.token, body: { nom: m.nom.toUpperCase() } })).status, 409, 'doublon (casse ignorée)');
  const r = await api('PATCH', `/matiere/matieres/${m.id}`, { token: mgr.token, body: { fournisseurs: [{ fournisseur_id: four.id, reference: 'REF-1', delai_jours: 5, prix: 12.5 }] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.fournisseurs[0].nom, four.nom);
  assert.equal(r.data.fournisseurs[0].tel, '0102030405');
  const u = (await api('GET', '/matiere/matieres?q=' + encodeURIComponent(m.nom), { token: usr.token })).data[0];
  assert.equal(u.fournisseurs[0].prix, undefined, 'le prix est réservé au gestionnaire');
  assert.equal((await api('PATCH', `/matiere/matieres/${m.id}`, { token: mgr.token, body: { stock_mini: 3000, version: 999 } })).status, 409, 'version périmée');
});

test('retrait : trace, refus au-delà du reste, chute, épuisé, double envoi', async () => {
  const m = await newMatiere({ longueur_mini: 200 });
  const p = await newPiece(m, 1000);
  assert.match(p.code, /^B\d{5,}$/);
  const take = (q, body = {}, tok = usr.token) => api('POST', `/matiere/pieces/${p.code}/prelevement`, { token: tok, body: { quantite: q, ...body } });
  const cid = '11111111-1111-4111-8111-' + Math.random().toString(16).slice(2, 14).padEnd(12, '0');
  const a = await take(350, { affaire: 'AF-42', commentaire: 'découpe bride', client_id: cid });
  assert.equal(a.status, 200);
  assert.equal(a.data.piece.restante, 650);
  assert.equal((await take(350, { client_id: cid })).data.deja, true, 'même envoi rejoué : pas de double retrait');
  assert.equal((await api('GET', `/matiere/pieces/${p.code}`, { token: usr.token })).data.piece.restante, 650);
  const over = await take(700);
  assert.equal(over.status, 409);
  assert.match(over.data.error, /Il ne reste que 650/);
  assert.equal((await take(0)).status, 400);
  const b = await take(500, {}, other.token);
  assert.equal(b.data.piece.statut, 'chute', '150 mm < 200 mm : chute');
  const last = await take(150);
  assert.equal(last.data.piece.statut, 'epuise');
  assert.equal((await take(1)).status, 409, 'épuisé');
  const det = (await api('GET', `/matiere/pieces/${p.code}`, { token: usr.token })).data;
  assert.deepEqual(det.mouvements.map((x) => [x.user_nom, x.delta]).reverse(), [[mgr.nom, 1000], [usr.nom, -350], [other.nom, -500], [usr.nom, -150]]);
  assert.equal(det.mouvements.find((x) => x.delta === -350).affaire, 'AF-42');
});

test('plusieurs personnes retirent en même temps : jamais plus que le reste', async () => {
  const m = await newMatiere({ longueur_mini: 0 });
  const p = await newPiece(m, 1000);
  const res = await Promise.all(Array.from({ length: 10 }, (_, i) => api('POST', `/matiere/pieces/${p.code}/prelevement`, { token: (i % 2 ? usr : other).token, body: { quantite: 150 } })));
  assert.equal(res.filter((r) => r.status === 200).length, 6);
  assert.equal(res.filter((r) => r.status === 409).length, 4);
  assert.equal((await api('GET', `/matiere/pieces/${p.code}`, { token: usr.token })).data.piece.restante, 100);
});

test('réception en plusieurs morceaux, total par matière, alerte seuil, correction et rebut', async () => {
  const m = await newMatiere({ stock_mini: 2500, longueur_mini: 0 });
  assert.equal((await api('GET', `/matiere/matieres/${m.id}`, { token: usr.token })).data.matiere.a_commander, true, 'rien en stock : à commander');
  const made = (await api('POST', '/matiere/pieces', { token: mgr.token, body: { matiere_id: m.id, quantite: 3000, nombre: 3, emplacement_id: emp.id, fournisseur_id: four.id } })).data;
  assert.equal(made.length, 3);
  assert.equal(new Set(made.map((x) => x.code)).size, 3);
  const row = (await api('GET', `/matiere/matieres?q=${encodeURIComponent(m.nom)}`, { token: usr.token })).data[0];
  assert.equal(row.total, 9000);
  assert.equal(row.nb_pieces, 3);
  assert.equal(row.a_commander, false);
  assert.equal((await api('POST', `/matiere/pieces/${made[0].code}/correction`, { token: mgr.token, body: { restant: 2950 } })).status, 400, 'motif obligatoire');
  const c = await api('POST', `/matiere/pieces/${made[0].code}/correction`, { token: mgr.token, body: { restant: 2950, commentaire: 'mesuré au mètre' } });
  assert.equal(c.data.piece.restante, 2950);
  assert.equal((await api('POST', `/matiere/pieces/${made[0].code}/correction`, { token: usr.token, body: { restant: 1, commentaire: 'x' } })).status, 403);
  await api('POST', `/matiere/pieces/${made[1].code}/rebut`, { token: mgr.token, body: { commentaire: 'tordue' } });
  const after = (await api('GET', `/matiere/matieres?q=${encodeURIComponent(m.nom)}`, { token: usr.token })).data[0];
  assert.equal(after.total, 2950 + 3000);
  assert.equal(after.a_commander, false);
  assert.equal((await api('GET', `/matiere/mouvements?matiere_id=${m.id}`, { token: usr.token })).data.some((x) => x.type === 'rebut'), true);
});

test('demandes : chacun voit les siennes, le gestionnaire traite et réceptionne', async () => {
  const m = await newMatiere();
  const d = (await api('POST', '/matiere/demandes', { token: usr.token, body: { matiere_id: m.id, quantite: 3, unite: 'barre', affaire: 'AF-7', urgence: 'urgente', commentaire: 'pour jeudi' } })).data;
  assert.match(d.code, /^D\d{5,}$/);
  assert.equal(d.libelle, m.nom);
  assert.equal(d.statut, 'demandee');
  const libre = (await api('POST', '/matiere/demandes', { token: other.token, body: { libelle: 'Laiton CuZn39 plat 40x10', quantite: 2 } })).data;
  assert.equal((await api('POST', '/matiere/demandes', { token: usr.token, body: { quantite: 1 } })).status, 400, 'matière obligatoire');
  const mine = (await api('GET', '/matiere/demandes', { token: usr.token })).data;
  assert.ok(mine.some((x) => x.id === d.id) && !mine.some((x) => x.id === libre.id), 'un utilisateur ne voit que ses demandes');
  const all = (await api('GET', '/matiere/demandes', { token: mgr.token })).data;
  assert.ok(all.some((x) => x.id === d.id) && all.some((x) => x.id === libre.id));
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: usr.token, body: { action: 'valider' } })).status, 403);
  assert.equal((await api('POST', `/matiere/demandes/${libre.id}/traiter`, { token: mgr.token, body: { action: 'refuser' } })).status, 400, 'raison du refus obligatoire');
  const refused = await api('POST', `/matiere/demandes/${libre.id}/traiter`, { token: mgr.token, body: { action: 'refuser', reponse: 'Déjà en stock chez Tacquet' } });
  assert.equal(refused.data.statut, 'refusee');
  assert.equal((await api('POST', `/matiere/demandes/${libre.id}/annuler`, { token: other.token })).status, 409, 'déjà refusée');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/annuler`, { token: other.token })).status, 403, 'pas celle d’un autre');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: mgr.token, body: { action: 'commander', fournisseur_id: four.id } })).data.statut, 'commandee');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/traiter`, { token: mgr.token, body: { action: 'valider' } })).status, 409, 'on ne revient pas en arrière');
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/annuler`, { token: usr.token })).status, 409, 'commande passée : seul le gestionnaire annule');
  const rec = await api('POST', `/matiere/demandes/${d.id}/recevoir`, { token: mgr.token, body: { pieces: [{ quantite: 3000, nombre: 3, emplacement_id: emp.id, n_coulee: 'C777' }] } });
  assert.equal(rec.status, 200);
  assert.equal(rec.data.pieces.length, 3);
  assert.equal((await api('GET', '/matiere/demandes', { token: usr.token })).data.find((x) => x.id === d.id).statut, 'recue');
  assert.equal((await api('GET', `/matiere/matieres/${m.id}`, { token: usr.token })).data.matiere.total, 9000);
  assert.equal((await api('POST', `/matiere/demandes/${d.id}/recevoir`, { token: mgr.token, body: { pieces: [{ quantite: 1 }] } })).status, 409, 'une demande ne se reçoit qu’une fois');
  const resume = (await api('GET', '/matiere/resume', { token: mgr.token })).data;
  assert.ok(Number.isInteger(resume.demandes_a_traiter));
});

test('étiquette QR du morceau, historique, export Excel ; fournisseurs et emplacements partagés', async () => {
  const m = await newMatiere();
  const p = await newPiece(m, 1650);
  const pdf = await api('GET', `/etiquettes.pdf?codes=${p.code}`, { token: mgr.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  assert.equal((await api('GET', `/etiquettes.pdf?codes=${p.code}`, { token: usr.token })).status, 403);
  assert.equal((await api('GET', '/emplacements', { token: usr.token })).status, 200, 'un utilisateur matière voit les emplacements');
  assert.equal((await api('GET', '/fournisseurs', { token: usr.token })).status, 200);
  assert.equal((await api('POST', '/fournisseurs', { token: usr.token, body: { nom: 'x' } })).status, 403);
  assert.equal((await api('PATCH', `/matiere/pieces/${p.code}`, { token: mgr.token, body: { n_coulee: 'ZZ9', certificat: 'CERT-1' } })).data.n_coulee, 'ZZ9');
  const hist = (await api('GET', `/matiere/pieces/${p.code}`, { token: usr.token })).data.historique;
  assert.ok(hist.some((h) => h.changements.n_coulee));
  assert.equal((await api('GET', '/matiere/export.xlsx', { token: usr.token })).status, 403);
  const x = await api('GET', '/matiere/export.xlsx', { token: mgr.token });
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.data);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Stock', 'Matières', 'Demandes', 'Retraits']);
  let found = false;
  wb.getWorksheet('Stock').eachRow((r) => { if (r.getCell(1).value === p.code) { found = true; assert.equal(r.getCell(3).value, 1650); } });
  assert.ok(found);
});
